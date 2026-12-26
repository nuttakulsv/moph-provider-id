# moph-provider-id

[![ci](https://github.com/nuttakulsv/moph-provider-id/actions/workflows/ci.yml/badge.svg)](https://github.com/nuttakulsv/moph-provider-id/actions/workflows/ci.yml)
[English](README.en.md)

ล็อกอินบุคลากรสาธารณสุขด้วย **Health ID** และ **Provider ID** ของกระทรวงสาธารณสุข ใช้ได้กับ TypeScript, JavaScript, Go และ Java มีเซิร์ฟเวอร์จำลองให้เขียนและเทสต์ได้ก่อนได้ client ID

```ts
const { url, state } = moph.login();              // พาผู้ใช้ไป Health ID
const user = await moph.callback(req.url, state); // กลับมาพร้อมข้อมูลจาก Provider ID

user.nameTh;                     // 'หมอทดสอบ สุขใจ'
user.organizations[0].hcode;     // '00001'
user.organizations[0].position;  // 'แพทย์'
```

![หน้าเข้าสู่ระบบ หน้า Health ID จำลอง และหน้าที่แสดงหน่วยงานหลังล็อกอิน](docs/login.webp)

เรียก `callback()` ครั้งเดียว ข้างในคือสามขั้น: แลก code กับ Health ID, เอา token ไปแลกกับ Provider ID แล้วดึงโปรไฟล์

## ลองใน 1 นาที

ต้องมี Node 24

```sh
git clone https://github.com/nuttakulsv/moph-provider-id && cd moph-provider-id
npm install
npm run mock              # Health ID และ Provider ID จำลอง ที่ http://localhost:9600
node examples/node.ts     # อีกหน้าต่างหนึ่ง แล้วเปิด http://localhost:3000
```

ในตัวจำลองมีแพทย์ที่ทำงานสองแห่ง พยาบาล และประชาชนที่ไม่มี Provider ID ให้ลองครบทุกกรณี ถ้าพอร์ต 3000 ไม่ว่าง ใช้ `MOPH_REDIRECT_URI=http://localhost:3939/callback node examples/node.ts`

## ติดตั้ง

**TypeScript / JavaScript** Node 20 ขึ้นไป

```sh
npm install github:nuttakulsv/moph-provider-id
```

```ts
import { MophID, UAT } from 'moph-provider-id';

const moph = new MophID({
  healthId: { clientId: process.env.HEALTH_CLIENT_ID!, clientSecret: process.env.HEALTH_CLIENT_SECRET! },
  providerId: { clientId: process.env.PROVIDER_CLIENT_ID!, secretKey: process.env.PROVIDER_SECRET_KEY! },
  redirectUri: 'https://example.go.th/callback',
  environment: UAT, // ไม่ใส่ = ระบบจริง
});
```

**Go**

```sh
go get github.com/nuttakulsv/moph-provider-id/go@latest
```

```go
moph, err := mophid.New(mophid.Config{ /* ... */ Environment: mophid.UAT})
to, state := moph.Login()
user, err := moph.Callback(ctx, r.URL.Query(), state)
if errors.Is(err, mophid.ErrNotProvider) { /* ล็อกอินได้ แต่ไม่ใช่บุคลากร */ }
```

**Java** 17 ขึ้นไป ผ่าน [JitPack](https://jitpack.io)

```xml
<repository><id>jitpack.io</id><url>https://jitpack.io</url></repository>

<dependency>
  <groupId>com.github.nuttakulsv</groupId>
  <artifactId>moph-provider-id</artifactId>
  <version>v1.0.1</version>
</dependency>
```

```java
var moph = new MophID(new MophID.Config(healthId, healthSecret, providerId, providerSecret, redirectUri, MophID.UAT, Set.of()));
var login = moph.login();
var user = moph.callback(code, state, error, savedState);
```

## ต้องทำเองสองอย่าง

1. **เก็บ `state` ไว้กับผู้ใช้คนนั้น** จนกว่าจะกลับมา ในเซสชันหรือคุกกี้ `HttpOnly; SameSite=Lax`
2. **ตรวจ `hcode`** บุคลากรทั่วประเทศที่มี Provider ID ล็อกอินผ่านได้หมด ต้องเช็กเองว่าคนนี้อยู่หน่วยงานของคุณ

ดูตัวอย่างเต็มรวมเซสชันและออกจากระบบที่ [examples/node.ts](examples/node.ts)

## ข้อมูลเพิ่มที่ขอได้

```ts
include: { permissions: true, positionType: true, mophTokens: true }
```

| ค่า | ได้อะไร |
|---|---|
| `permissions` | `isHrAdmin`, `isDirector` |
| `positionType` | `positionType` |
| `mophTokens` | token สำหรับระบบอื่นของกระทรวง เช่น FDH เก็บเหมือนรหัสผ่าน |

## ข้อผิดพลาด

| TypeScript | Go | Java | เกิดเมื่อ |
|---|---|---|---|
| `denied` | `ErrDenied` | `DENIED` | ผู้ใช้กดยกเลิก |
| `state` | `ErrState` | `STATE` | ไม่ใช่การล็อกอินเดียวกัน หรือหมดเวลา |
| `code` | `ErrCode` | `CODE` | code ผิด ใช้แล้ว หรือหมดอายุ ถ้าเจอทุกครั้งให้ดู client ID และ secret ของ **Health ID** เพราะระบบตอบข้อความเดียวกัน |
| `not_provider` | `ErrNotProvider` | `NOT_PROVIDER` | ล็อกอินได้ แต่ไม่มี Provider ID |
| `config` | `ErrConfig` | `CONFIG` | client ID หรือ secret ของ Provider ID ผิด หรือ redirect URI ไม่ตรง |
| `unavailable` | `ErrUnavailable` | `UNAVAILABLE` | ติดต่อระบบไม่ได้ ลองใหม่ได้ |

## ควรรู้

- ต้องมีรหัสสองชุด ของ Health ID และของ Provider ID ใช้แทนกันไม่ได้ และชุดทดสอบ (UAT) กับระบบจริงแยกกัน
- เลขบัตรประชาชนไม่มีในโปรไฟล์ มีแค่ค่าแฮช `hashCid`
- เขียนตามคู่มือของกระทรวงฉบับ 1 กรกฎาคม 2567 ทดสอบกับตัวจำลอง และเช็กทุกสัปดาห์ว่าเซิร์ฟเวอร์จริงทั้งสองชุดยังตอบแบบเดิม **ยังไม่เคยลองกับ client ID จริง** ถ้าคุณมีและลองแล้ว ช่วย[เล่าผลให้ฟัง](https://github.com/nuttakulsv/moph-provider-id/issues)หน่อย

โครงการนี้ไม่ได้เป็นของกระทรวงสาธารณสุข

## ที่เกี่ยวข้อง

[thaid](https://github.com/nuttakulsv/thaid) ล็อกอินประชาชนด้วย ThaID ·
[tangrath-login](https://github.com/nuttakulsv/tangrath-login) ล็อกอินประชาชนด้วยทางรัฐ ·
[thailand-post-api](https://github.com/nuttakulsv/thailand-post-api) เช็กพัสดุไปรษณีย์ไทย

MIT
