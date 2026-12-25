package io.github.nuttakulsv.mophid;

import static io.github.nuttakulsv.mophid.MophIDException.Code.*;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.MissingNode;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/** Logs health workers in with Health ID and Provider ID of the Thai Ministry of Public Health. Safe to share between threads. */
public final class MophID {
    /** The addresses of the two systems. */
    public record Environment(String healthId, String providerId) {}

    public static final Environment PRODUCTION = new Environment("https://moph.id.th", "https://provider.id.th");
    /** The test system of the ministry. It has its own client IDs. */
    public static final Environment UAT = new Environment("https://uat-moph.id.th", "https://uat-provider.id.th");
    /** What "npm run mock" starts. */
    public static final Environment MOCK = new Environment("http://localhost:9600", "http://localhost:9600");

    /** Extra data to ask for. You may need permission for it. */
    public enum Extra {
        PERMISSIONS("moph_idp_permission"), POSITION_TYPE("position_type"), MOPH_TOKENS("moph_center_token");

        final String param;

        Extra(String param) {
            this.param = param;
        }
    }

    /** From two registrations: Health ID handles the login, Provider ID knows who works where. */
    public record Config(String healthClientId, String healthClientSecret, String providerClientId, String providerSecretKey,
            String redirectUri, Environment environment, Set<Extra> extras) {
        @Override
        public String toString() {
            return "Config[" + environment + "]"; // no secrets in logs
        }
    }

    /** Redirect the visitor to url, and keep state in their session until the callback. */
    public record Login(String url, String state) {}

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final SecureRandom RANDOM = new SecureRandom();
    private final Config config;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    public MophID(Config c) {
        Map<String, String> values = new LinkedHashMap<>();
        values.put("healthClientId", c.healthClientId());
        values.put("healthClientSecret", c.healthClientSecret());
        values.put("providerClientId", c.providerClientId());
        values.put("providerSecretKey", c.providerSecretKey());
        values.put("redirectUri", c.redirectUri());
        values.forEach((name, value) -> {
            if (value == null || !value.matches("[\\x21-\\x7e]+")) throw new MophIDException(CONFIG, name + " is missing, or has spaces or line breaks in it");
        });
        Environment e = c.environment() == null ? PRODUCTION : c.environment();
        config = new Config(c.healthClientId(), c.healthClientSecret(), c.providerClientId(), c.providerSecretKey(), c.redirectUri(),
                new Environment(secure(e.healthId()), secure(e.providerId())), c.extras() == null ? Set.of() : Set.copyOf(c.extras()));
    }

    public Login login() {
        byte[] b = new byte[32];
        RANDOM.nextBytes(b);
        String state = Base64.getUrlEncoder().withoutPadding().encodeToString(b);
        return new Login(config.environment().healthId() + "/oauth/redirect?" + form(Map.of("client_id", config.healthClientId(),
                "redirect_uri", config.redirectUri(), "response_type", "code", "state", state)), state);
    }

    /**
     * Pass the parameters of the callback URL, null for those that are missing.
     *
     * @param savedState the state from login()
     */
    public Provider callback(String code, String state, String error, String savedState) {
        if (savedState == null || savedState.isEmpty() || state == null
                || !MessageDigest.isEqual(state.getBytes(StandardCharsets.UTF_8), savedState.getBytes(StandardCharsets.UTF_8)))
            throw new MophIDException(STATE, "the login is missing or does not match this callback");
        if (error != null && !error.isEmpty()) throw new MophIDException(DENIED, error);
        if (code == null || code.isEmpty()) throw new MophIDException(CODE, "the callback has no code");

        String health = token(call(HttpRequest.newBuilder(URI.create(config.environment().healthId() + "/api/v1/token"))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form(Map.of("grant_type", "authorization_code", "code", code, "redirect_uri", config.redirectUri(),
                        "client_id", config.healthClientId(), "client_secret", config.healthClientSecret()))))));
        String body = JSON.createObjectNode().put("client_id", config.providerClientId()).put("secret_key", config.providerSecretKey())
                .put("token_by", "Health ID").put("token", health).toString();
        String provider = token(call(HttpRequest.newBuilder(URI.create(config.environment().providerId() + "/api/v1/services/token"))
                .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(body))));
        String extras = config.extras().stream().map(x -> x.param + "=1").collect(Collectors.joining("&"));
        return provider(call(HttpRequest.newBuilder(URI.create(config.environment().providerId() + "/api/v1/services/profile?" + extras))
                .header("Authorization", "Bearer " + provider).header("client-id", config.providerClientId()).header("secret-key", config.providerSecretKey())));
    }

    private JsonNode call(HttpRequest.Builder request) {
        HttpRequest req = request.timeout(Duration.ofSeconds(15)).build();
        HttpResponse<String> res;
        try {
            res = http.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new MophIDException(UNAVAILABLE, "could not reach " + req.uri().getHost(), e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new MophIDException(UNAVAILABLE, "interrupted", e);
        }
        JsonNode answer;
        try {
            answer = JSON.readTree(res.body());
        } catch (JsonProcessingException e) {
            answer = MissingNode.getInstance();
        }
        int status = res.statusCode();
        if (status == 200) {
            if (!answer.path("data").isObject()) throw new MophIDException(UNAVAILABLE, req.uri().getHost() + " sent something other than data");
            return answer.path("data");
        }
        String message = (text(answer, "message") + " " + text(answer, "message_th")).strip();
        throw new MophIDException(code(status, message.toLowerCase(Locale.ROOT)), message.isEmpty() ? "HTTP " + status : message);
    }

    private static MophIDException.Code code(int status, String message) {
        if (message.contains("no provider id") || message.contains("not provider id")) return NOT_PROVIDER;
        if (status == 401) return CONFIG;
        if (status == 422) return message.contains("redirect uri") || message.contains("client id not match") ? CONFIG : CODE;
        return UNAVAILABLE;
    }

    private static String token(JsonNode data) {
        String token = text(data, "access_token");
        if (token.isEmpty()) throw new MophIDException(UNAVAILABLE, "the answer has no access token");
        return token;
    }

    private static String secure(String url) {
        URI u = URI.create(url);
        if (!"https".equals(u.getScheme()) && !Set.of("localhost", "127.0.0.1").contains(String.valueOf(u.getHost())))
            throw new MophIDException(CONFIG, "the environment must use https");
        return url.replaceAll("/+$", "");
    }

    private static String form(Map<String, String> values) {
        return values.entrySet().stream().map(e -> e.getKey() + "=" + URLEncoder.encode(e.getValue(), StandardCharsets.UTF_8)).collect(Collectors.joining("&"));
    }

    private static String text(JsonNode node, String name) {
        JsonNode v = node.path(name);
        return v.isNull() ? "" : v.asText("").strip();
    }

    /** The guide says these are strings, and its example shows booleans. */
    private static boolean yes(JsonNode node, String name) {
        String v = text(node, name);
        return v.equalsIgnoreCase("true") || v.equals("1");
    }

    private static Provider provider(JsonNode p) {
        if (text(p, "provider_id").isEmpty() || text(p, "account_id").isEmpty()) throw new MophIDException(UNAVAILABLE, "the profile has no provider ID");
        List<Provider.Organization> organizations = new ArrayList<>();
        for (JsonNode o : p.path("organization")) {
            JsonNode a = o.path("address");
            organizations.add(new Provider.Organization(text(o, "hcode"), text(o, "hname_th"), text(o, "hname_eng"), text(o, "position"), text(o, "affiliation"),
                    text(o, "expertise"), text(o, "license_id"), text(o, "license_expired_date"), text(o, "business_id"), text(o, "tax_id"),
                    text(a, "province"), text(a, "district"), text(a, "sub_district"), text(a, "zip_code"), text(o, "position_type"),
                    yes(o, "is_hr_admin"), yes(o, "is_director"),
                    new Provider.Tokens(text(o, "moph_access_token_idp"), text(o, "moph_access_token_idp_fdh"), text(o, "moph_access_token_idp_pcu"))));
        }
        String title = text(p, "special_title_th");
        return new Provider(text(p, "account_id"), text(p, "provider_id"), text(p, "hash_cid"), title.isEmpty() ? text(p, "title_th") : title,
                text(p, "name_th"), text(p, "name_eng"), text(p, "firstname_th"), text(p, "lastname_th"), text(p, "firstname_en"), text(p, "lastname_en"),
                List.copyOf(organizations));
    }
}
