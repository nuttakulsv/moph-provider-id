# moph-provider-id

[ภาษาไทย](README.md)

Login for Thai health workers with **Health ID** and **Provider ID** of the Ministry of Public Health (MOPH), for TypeScript, JavaScript, Go and Java. Comes with a mock server, so you can build before you have credentials.

```ts
const { url, state } = moph.login();              // send the visitor to Health ID
const user = await moph.callback(req.url, state); // who they are, and where they work
```

![Login page, mock Health ID, and the page with the workplaces](docs/login.webp)

`callback()` does three things: it swaps the code at Health ID, swaps that token at Provider ID, and gets the profile.

## Try it

With Node 24:

```sh
git clone https://github.com/nuttakulsv/moph-provider-id && cd moph-provider-id
npm install
npm run mock              # http://localhost:9600
node examples/node.ts     # in another terminal, then open http://localhost:3000
```

## Install

- `npm install github:nuttakulsv/moph-provider-id` (Node 20+)
- `go get github.com/nuttakulsv/moph-provider-id/go@latest`
- JitPack: `com.github.nuttakulsv:moph-provider-id:v1.0.0` (Java 17+)

## Your part

1. Keep `state` in the visitor's session until the callback.
2. Check `hcode`. Every health worker in the country can log in, so make sure this one works for you.

## Good to know

- You need two sets of credentials, one for Health ID and one for Provider ID. The test system (UAT) has its own.
- Error codes: `denied`, `state`, `code`, `not_provider`, `config`, `unavailable`. Health ID gives the same answer for a bad code and a bad secret, so if you always get `code`, check the secret.
- Written from the ministry's guide of July 2024 and tested against the mock. CI asks the real servers every week with made-up credentials. **It has not been used with real credentials yet.**

Not affiliated with the ministry. MIT licence.
