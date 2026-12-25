package io.github.nuttakulsv.mophid;

import static io.github.nuttakulsv.mophid.MophIDException.Code.*;
import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

class MophIDTest {
    static Process process;
    static String mock;

    /** The same mock server that the TypeScript tests use. It needs Node 24. */
    @BeforeAll
    static void start() throws Exception {
        process = new ProcessBuilder("node", "-e", "import('../src/mock.ts').then(m => m.startMock(0)).then(m => console.log(m.url))")
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        mock = new BufferedReader(new InputStreamReader(process.getInputStream())).readLine();
    }

    @AfterAll
    static void stop() {
        process.destroy();
    }

    static MophID client(String healthSecret, String providerSecret, String redirect, String url, MophID.Extra... extras) {
        return new MophID(new MophID.Config("h", healthSecret, "p", providerSecret, redirect, new MophID.Environment(url, url), Set.of(extras)));
    }

    static MophID client(MophID.Extra... extras) {
        return client("s", "k", "https://example.com/callback", mock, extras);
    }

    /** Picks someone on the mock's page and returns the parameters of the callback. */
    static Map<String, String> visit(String url, String person) throws Exception {
        var res = HttpClient.newHttpClient().send(HttpRequest.newBuilder(URI.create(url + "&mock_person=" + person)).build(), HttpResponse.BodyHandlers.discarding());
        Map<String, String> q = new HashMap<>();
        for (String pair : URI.create(res.headers().firstValue("location").orElseThrow()).getRawQuery().split("&")) {
            String[] kv = pair.split("=", 2);
            q.put(kv[0], URLDecoder.decode(kv[1], StandardCharsets.UTF_8));
        }
        return q;
    }

    static Provider callback(MophID moph, Map<String, String> q, String state) {
        return moph.callback(q.get("code"), q.get("state"), q.get("error"), state);
    }

    static Provider login(MophID moph, String person) throws Exception {
        var l = moph.login();
        return callback(moph, visit(l.url(), person), l.state());
    }

    static void fails(MophIDException.Code code, Executable call) {
        assertEquals(code, assertThrows(MophIDException.class, call).code());
    }

    @Test
    void provider() throws Exception {
        Provider p = login(client(), "0");
        assertEquals("0000000000001", p.providerId());
        assertEquals("นายแพทย์", p.titleTh());
        assertEquals("00002", p.organizations().get(1).hcode());
        assertEquals("", p.organizations().get(0).licenseExpires());
        assertFalse(p.organizations().get(0).director());

        p = login(client(MophID.Extra.values()), "0");
        assertTrue(p.organizations().get(0).director());
        assertFalse(p.organizations().get(0).hrAdmin());
        assertTrue(p.organizations().get(1).hrAdmin());
        assertFalse(p.organizations().get(1).director());
        assertEquals("mock-idp-token", p.organizations().get(0).tokens().idp());
        assertFalse(p.toString().contains("mock-idp-token"));
    }

    @Test
    void refusals() throws Exception {
        MophID moph = client();
        fails(NOT_PROVIDER, () -> login(moph, "2"));
        fails(DENIED, () -> login(moph, "deny"));
        fails(CODE, () -> login(client("wrong", "k", "https://example.com/callback", mock), "0"));
        fails(CONFIG, () -> login(client("s", "wrong", "https://example.com/callback", mock), "0"));

        var l = moph.login();
        var q = visit(l.url(), "0");
        fails(STATE, () -> callback(moph, q, "other"));
        fails(STATE, () -> callback(moph, q, null));
        fails(STATE, () -> moph.callback("x", "", null, ""));
        callback(moph, q, l.state());
        fails(CODE, () -> callback(moph, q, l.state()));
        var again = visit(l.url(), "0");
        fails(CONFIG, () -> callback(client("s", "k", "https://example.com/other", mock), again, l.state()));
    }

    @Test
    void strangeAnswers() throws Exception {
        String[] answer = {""};
        int[] status = {200};
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/", x -> {
            byte[] body = answer[0].getBytes(StandardCharsets.UTF_8);
            x.sendResponseHeaders(status[0], body.length);
            x.getResponseBody().write(body);
            x.close();
        });
        s.start();
        try {
            MophID moph = client("s", "k", "https://example.com/callback", "http://127.0.0.1:" + s.getAddress().getPort());
            for (String body : new String[] {"<html>", "{\"data\":{}}", "null", "{\"data\":{\"access_token\":\"t\"}}"}) {
                answer[0] = body;
                fails(UNAVAILABLE, () -> moph.callback("c", "s", null, "s"));
            }
            status[0] = 500;
            fails(UNAVAILABLE, () -> moph.callback("c", "s", null, "s"));
        } finally {
            s.stop(0);
        }
    }

    @Test
    void settings() {
        fails(CONFIG, () -> client("s", "k", "https://example.com/callback", "http://example.com"));
        var e = assertThrows(MophIDException.class, () -> client("s", "top\nsecret", "https://example.com/callback", mock));
        assertFalse(e.toString().contains("top"));
        assertFalse(new MophID.Config("h", "topsecret", "p", "k", "r", MophID.UAT, null).toString().contains("topsecret"));
    }
}
