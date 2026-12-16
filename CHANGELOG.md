# Changelog

Alla noterbara ändringar i IT-Ticket dokumenteras här.

Formatet följer [Keep a Changelog](https://keepachangelog.com/sv/1.1.0/) och
projektet använder [semantisk versionering](https://semver.org/lang/sv/).

IT-Ticket levereras rullande från `main` (en instans per deployment). Sektionen
**[Orutinerat]** speglar det aktuella `main` som ännu inte taggats som release.

## [Orutinerat]

### Ärenden och backup (2026-12-16)
- Backup hoppar över filreferenser som saknades redan före databaskopian och som fortfarande saknas, och varnar med antal och högst fem filnamn (högst 80 tecken var). Filer som fanns före kopian eller som laddats upp efter den krävs fortfarande och gör backupen ofullständig om de saknas i arkivet. Saknas uppladdningsmappen helt, eller kan den inte läsas, misslyckas backupen om databasen refererar till filer. Överstiger saknade bilagor och logotyp max(5, 10 % av bilageraderna) avbryts backupen med en uppmaning att kontrollera uppladdningsvolymen; saknade bilder i rik text räknas inte in.
- Betrodda e-postsvar öppnar lösta och stängda ärenden igen. Svar via Navets portal öppnar lösta ärenden; stängda ärenden är fortsatt spärrade där. Statusbytet historikförs och skickas som webhook. Ett eget portalsvar som öppnar ärendet blir inte en oläst uppdatering för den som skrev det.
- Publika svar på otilldelade ärenden skickar push till personalen; interna anteckningar från overifierade avsändare gör det inte. Ärenden från publika formuläret och Navets portal historikförs och skickar skapandewebhook och personalnotis.
- Redigeringsformuläret kan ta bort handläggare och företag. Formuläret fylls i från en nyhämtad version av ärendet, och ett utkast hör till den version det gjordes mot: samma version återställs med knappen "Släng utkastet", och har ärendet ändrats sedan dess visas serverns värden och användaren väljer "Återställ utkastet" eller "Släng utkastet". Utkast kastas aldrig tyst. Ändras ärendet medan formuläret är öppet ändras ingenting i formuläret; en notis säger att någon annan har ändrat ärendet, och "Läs in senaste versionen" hämtar den nya versionen, mallsvar inräknade, efter en fråga om det finns osparade ändringar.
- En sparad bilaga tas bort först efter bekräftelse.
- Kanban har sidnumrering och behåller flik, filter och sökning när man går tillbaka från ett ärende.
- På mobil öppnas "Mer"-menyn inom skärmen, och statusvalet i ärendevyn skyms inte längre av "Nytt"-knappen.

### Säkerhet och verifiering (2026-11-17)
- Kontoradering bevarar kommentarernas text och tidigare redigeringstid. Ändrad författarattribution ger inte längre en ny redigeringsmarkering.
- Företagsvyer uppdaterar kontaktlistor och ärendestatistik direkt efter kontakt- och ärendeändringar, även kontaktimport.
- Uppdaterad JSON-parser och filuppladdning till rättade beroendeversioner.
- Interna bilder och mailbilagor skyddas i både delningslistor och direkta filhämtningar. Osparade editorbilder delas först när de sparats i publikt innehåll. Interna e-postsvar skickas inte vidare som publika webhookhändelser.
- KB-bilder raderas först när alla lagrade referenser är borta och uppladdningsfristen gått ut, även vid artikeländring och radering.
- Färska och schemalagda backuper verifierar att databaskopians filreferenser finns i ZIP:en innan framgång rapporteras. Obligatorisk offsite utan giltigt kommando ger felstatus.
- Webhooks försöker igen efter DNS-fel med ordinarie backoff. KB-formulär skjuter upp PWA-omladdning vid osparat arbete, och autentisering fungerar även när lokal tokenlagring kastar.
- Äldre filer med okänt ursprung visas enbart för personal tills de uttryckligen laddas upp för delning igen. Migration 096 bevarar filerna och belagd publik användning; se driftrutinen i docs/OPERATIONS.md.
- Beroendegaten avvisar misslyckade eller ofullständiga audit-svar. Routetesterna omfattar även Navets supportportal.
- Administrationsverktyg för granskad engångskoppling av äldre beställarärenden till befintliga Navet-användare, med torrkörning, privat backup och atomisk loggning. Ingen automatisk e-postmatchning eller delning av bilagor.
### Mina ärenden (2026-11-17)
- Mejl och svar behåller radbrytningar och stycken. Befintlig textvisare ger läsbara listor och klickbara länkar som öppnas separat från ärendet.

### Mallval (2026-11-16)
- ”Ta hjälp av en mall” öppnar mallistan direkt i felanmälan och när du skapar ärenden. Bekräftelsen innan ifylld text ersätts finns kvar.

### Ärendevy (2026-11-13)
- Sparade lösningar visas även om webbläsaren har ett tomt lokalt lösningsutkast. Påbörjade utkast med innehåll bevaras.

### E-postfilter (2026-11-11)
- Mottagarfilter med `EMAIL_INBOUND_EXCLUDED_RECIPIENTS`: mejl till angivna adresser i Till/Kopia sparas i `Processed` utan ärenden, kommentarer eller bekräftelser. Compose undantar Teknikstandard som standard så IT-kontot kan vara kvar i gruppen för backup.

### Backend-granskning (2026-10-09, branch `audit-fixes`)

#### Brytande ändringar
- **Webhook-signaturen har ändrats.** `X-Webhook-Signature` är nu
  `hex(HMAC-SHA256(secret, timestamp + "." + id + "." + rawBody))`. Två nya headers
  följer med: `X-Webhook-Timestamp` (unix-sekunder, nytt värde per försök) och
  `X-Webhook-Id` (leverans-UUID, oförändrat över omförsök). Den gamla signaturen över
  enbart body verifierar inte längre — **uppdatera alla mottagare före deploy**.
  Mottagaren ska verifiera över råa bytes, jämföra i konstant tid, avvisa timestamps
  äldre än ~5 min och deduplicera på id. Redirects följs aldrig (3xx = slutgiltigt fel).
  `ticket.updated` skickas bara vid statusändring och har en minimal payload
  (`id`, `status`, `priority`, `assigned_to`, `title`, `updated_fields`) — notes och
  lösningstext lämnar inte längre systemet.
- **SVG accepteras inte längre** som ärendebilaga, KB-bild eller logotyp. Redan uppladdade
  SVG-bilagor serveras fortsatt som tvingad nedladdning.
- **Lösenordspolicy:** minst 12 tecken, högst 72 byte, minst 3 av 4 teckenklasser *eller*
  minst 16 tecken; alla tecken tillåts (tidigare krävdes alla fyra klasser ur en fast
  specialteckenmängd). Gäller byte, återställning och admin-skapade konton. bcrypt-kostnad
  12 med omhashning vid inloggning.
- **Konton som en admin skapar måste byta lösenord vid första inloggningen**
  (`mustChangePassword` i login- och `/auth/me`-svaren).
- **Alla loggas ut vid deploy en gång.** Refresh-tokens lagras nu hashade och tabellen
  rensas av migrationen. Refresh läser enbart HttpOnly-cookien (inte body). Återanvändning
  av en redan roterad token återkallar hela token-familjen. Ett lösenordsbyte återkallar
  alla andra sessioner och utestående access-tokens (`token_version`).
- **`POST /api/auth/logout` kräver ingen access-token** (och är CSRF-undantagen) och
  svarar `204`. `POST /api/auth/change-password` svarar nu även med `accessToken` för den
  pågående sessionen.
- **Enhetlig ärendebehörighet:** alla inloggade läser alla ärenden och underresurser;
  skriva får admin, tilldelad, skapare eller vem som helst på ett otilldelat ärende
  (`docs/adr/0001-unified-ticket-access-policy.md`). Tidigare gav olika routes olika
  403:or.
- **Drift:** backend-porten publiceras bara på loopback (`127.0.0.1:3002`); containrarna
  kör som icke-root (befintliga datavolymer kräver ett engångs-`chown 1000:1000`, se
  `docs/OPERATIONS.md`); `init.ts` kräver `ADMIN_EMAIL` (exempelvärdet är borttaget från
  `.env.example`); web push kräver `VAPID_SUBJECT`; produktion bakom TLS ska sätta
  `COOKIE_SECURE=true` i Portainer-stacken, som är en separat kopia av compose-filen.

#### Tillagt
- Backuper: lista och ladda ned lagrade backup-filer (`GET /api/backup/files`,
  `GET /api/backup/files/:name`, även i Inställningar), kvarhållning i dagar, ZIP-verifiering,
  fri-diskutrymmeskontroll, persisterade felräknare med push till admin, timeout på
  off-site-kommandot, `rclone` i serverbilden, WAL-säker kopia före restore och
  `PRAGMA quick_check` innan bytet. Graceful shutdown väntar på en pågående backup.
- Publika formuläret: honeypot-fält (`website`) och minsta ifyllnadstid (`formStartedAt`).
- KB: `status` (admin), `fields=list` (förhandsvisning), `page`/`limit` på artikellistan,
  utgångsdatum på delningslänkar (`expiresInDays`); kontakter: `page`/`limit`/`search`,
  validering och `409` på dubblett-e-post (skiftlägesokänsligt).
- Dokumentation: `docs/openapi.yaml` täcker nu alla 160 operationer och CI jämför monterade
  routes mot specen (`scripts/check-openapi-coverage.mjs`); `docs/API.md` uppdaterad;
  ADR-katalog `docs/adr/` med de tre besluten från den här granskningen.

#### Förbättrat
- Databas: 19 framåtmigrationer (072–090) — ISO-tidsstämplar, innehållsbaserad
  `updated_at`-trigger, saknade FK-index, unik `contacts.email` utan skiftläge,
  `kb_articles_fts` med svenskanpassad tokenizer, gemensam migrationskörare med
  pre-migration-snapshots. Appkod skriver alltid ISO-tidsstämplar
  (`docs/adr/0003-iso-timestamps-written-by-app-code.md`).
- E-post: pollern överlever token-fel vid uppstart, skydd mot auto-svar och backscatter,
  avsändarförtroende för `[#id]`-svar, Message-ID-dedupe, transaktionell ärendeskapning,
  dygnstak per avsändare, escapad HTML i utgående mallar, poolad SMTP-transport,
  omförsök på påminnelser.
- Push: endast https mot kända push-tjänster, subscribe/unsubscribe per ägare, timeouts.
- API: samma validering för PUT/bulk/import, transaktionella mall- och checklistskrivningar,
  bulk-operationer i bitar med audit-rader, audit-rader för inställningar och branding,
  webhook-SSRF-intervall, request-id-validering, `LOG_LEVEL` och loggredigering.
- nginx: `real_ip`, en gemensam header-map så ingen `location` tappar säkerhetsheaders,
  maskerade token-sökvägar i access-loggen, wget-healthcheck, säkrare setup/uninstall.

#### Beroenden (2026-10-09)
- Säkerhetsrättningar i båda beroendeträden (multer 2.4, nodemailer 10, mailparser 3.9.37,
  m.fl.). Kvarstår: två måttliga advisories via `@tailwindcss/typography` vars enda fix är
  en nedgradering.

### Gränssnitt (2026-10-07 – 2026-10-08)
- 2026-10-07: förenklade ärendeflöden och formulär (ärendelista, tabell, filterfält,
  KB-artikelformulär, användarlista); delvisa ärendesparningar fixade och länksökningar
  skjuts upp tills de behövs.
- 2026-10-08: mjukare former i delade UI-komponenter och förenklad temastilning
  (appen har sju teman); KB-knappen "Hantera" följer den delade
  åtgärdsstilen. `DESIGN.md` omskriven.

### Förenklat (2026-10-06)
- Borttagen onboarding-dialog för första kundföretaget; företag hanteras fortsatt via inställningarna.
- Borttagna oanvända klienttyper och API-hjälpar. Aktiva och avslutade ärenden delar URL-filter, sortering, sidbyte och bulkmarkering.
- **API-kontraktsändring:** ärendesvar och rapporternas KPI-detaljer innehåller inte längre `sla_response_deadline`, `sla_resolution_deadline`, `sla_response_met`, `sla_resolution_met`, `sla_paused_at` eller `sla_paused_duration`. Historiska värden i databasen bevaras. Externa konsumenter behöver sluta läsa dessa avvecklade fält.

Omfattande vidareutveckling sedan v1.5 (april 2026). Sammanfattat per tema —
för commit-nivå, se git-historiken.

### Tillagt
- **Delningslänks-expiry:** Publika delningslänkar för ärenden får nu konfigurerad
  utgångstid (default 30 dagar, valbart 1–365 dagar vid skapande). Utgångna länkar
  returnerar 404 (fail-closed). `POST /api/shares/ticket/{ticketId}` accepterar nu
  valfri `{ "expiresInDays": <int> }` i body; `GET /api/shares/ticket/{ticketId}`
  och `GET /api/shares/public/{token}` rapporterar `expires_at` / `share_expires_at`.
  **Viktig drift-not:** befintliga delningslänkar (skapade före uppgraderingen) får
  automatiskt `expires_at = uppgraderingstidpunkt + 30 dagar` via migration 067 —
  de slutar fungera 30 dagar efter deploy om inte beställaren av ärendet/tekniker
  manuellt förnyar länken. Audit-loggning av `share_create` / `share_delete` med
  `api_key_id`-attribution vid API-nyckelbaserade åtgärder.
- **SSO-inloggning (OIDC):** Authorization Code + PKCE mot valfri IdP (t.ex.
  Microsoft Entra ID). Aktiveras med `OIDC_*`-env-vars — SSO-knappen visas bara
  när allt är konfigurerat. Kräver befintligt konto (ingen auto-provisionering):
  en okänd identitet nekas (`/login?sso_error=unknown_user`) i stället för att
  skapas. Identiteten matchas på **paret** (`oidc_sub`, `oidc_iss`) — `sub` är
  bara unikt inom en issuer, så issuern lagras bredvid i kolumnen `oidc_iss`
  (migration 068, som också ersätter unik-indexet på `oidc_sub` med ett på
  paret). Finns ingen länkad rad härleds **exakt en** adress ur claims och
  matchas mot `users.email`, i förtroendeordning som beror på om IdP:n är
  Entra: på en Entra-issuer `preferred_username` när den innehåller `@` (för en
  tenant-medlem normalt UPN:en, vars suffix Entra kräver ska vara en
  verifierad domän — men `preferred_username` är Microsofts egen dokumenterat
  ostabila claim, så förtroendet är gatat till just Entra-issuers), annars
  `email` men bara när den är positivt verifierad (`xms_edov: true` eller
  `email_verified: true`); på en generisk OIDC-issuer bara `email` med
  `email_verified: true` — utan Entras UPN-domängaranti finns inget annat att
  lita på. **Ingen fallback:** matchar den valda adressen inget konto blir
  svaret `unknown_user` — nästa claim provas aldrig som andra chans, eftersom
  en overifierad `email` kan komma från `otherMails` som användaren själv kan
  sätta (nOAuth). En admin kan **koppla loss SSO-länken** på ett konto
  (Inställningar → Administration → Systemanvändare → "Koppla loss SSO"); det
  nollar både `oidc_sub` och `oidc_iss` och återkallar kontots refresh-tokens
  (ett redan utfärdat access-token lever dock kvar i upp till 15 minuter).
  **Endast en tenant kan autentisera** — `OIDC_ISSUER_URL` måste namnge exakt
  en tenant. `/common` och `/organizations` avvisas eftersom deras issuer är en
  platshållarmall som gör `iss`-kontrollen självrefererande (vilken Entra-tenant
  som helst skulle validera); `/consumers` avvisas på segmentnamnet, och
  Microsofts konsument-tenant (`9188040d-…`) även på GUIDen i den upptäckta
  issuern — den ger nämligen en konkret issuer och fångas inte av
  platshållarkontrollen. Egna rate-limiters för login/callback.
  **Viktig drift-not:** konton som SSO-länkades före migration 068 har
  `oidc_sub` satt men `oidc_iss` NULL — den halva identiteten kan inte bevisas
  tillhöra den konfigurerade issuern, så de kontona nekas vid SSO-inloggning
  tills en admin kopplar loss länken (kontot länkas då om vid nästa lyckade
  inloggning). Lösenordsinloggning påverkas inte.
- **Markdown-bilagor:** `.md`/`.markdown` tillåtna som ticket-bilagor (validering
  i alla tre lager: filväljare, klient-schema, backend-allowlist).
- **Tvåvägs-e-post / kundloop:** teknikerns publika svar mejlas trådat till
  beställaren; inkommande kundsvar blir kommentar och notifierar tilldelad
  tekniker (push/mejl/webhook). Admin-styrd på/av i Integrationer.
- **Äkta fakturor:** global gapless löpnummerserie, moms (25 % default,
  överstyrbar per faktura), billbar tid med arbetsdatum och redigering, samt
  skydd mot dubbelfakturering (tidsposter stämplas med `invoice_id`).
- **SLA-verkställighet:** schemalagd kontroll flaggar passerade SLA-deadlines på
  öppna ärenden och eskalerar via webhook/mejl/push.
- **Backup-schema-UI:** pausa, schemalägg tid, retention och kör-nu från admin.
- **AI-funktioner:** deflection-portal, svarsutkast, sammanfattning och
  kategoriförslag (Claude), med månatlig token-circuit-breaker.
- **Kunskapsbas:** bulk-import (`.md`/`.txt` med YAML-frontmatter), bild-lightbox,
  fulltextsökning (FTS5), Markdown→HTML med GFM.
- **Integration & API:** API-nycklar (SHA-256), HMAC-signerade webhooks,
  e-post→ärende via IMAP (M365 OAuth2), web push, PWA.

### Ändrat
- **BRYTANDE — API-nycklar kräver `admin`-scope för administrativa endpoints.**
  Tidigare räckte det att nyckelns *ägare* var administratör, vilket gjorde att
  en nyckel avsedd för läsning nådde hela admin-ytan. Nyckeln är credentialen
  och dess scope kan bara inskränka åtkomsten, aldrig utöka den.
  **Efter uppgradering slutar befintliga nycklar fungera mot admin-endpoints**
  (inklusive backup-nedladdning) — skapa en ny nyckel med Admin-scope under
  Inställningar → Integrationer. Detta är avsiktligt: att retroaktivt ge
  gamla nycklar admin-scope hade bevarat sårbarheten.
- Tidszonshantering konsekvent `Europe/Stockholm` i hela stacken.
- Stora refaktorer av Settings; UI/UX- och tillgänglighetslyft (WCAG AA-kontrast
  i ljusa teman, badge-kontraster, Kanban-tangentbordsnavigering).
- Node 20 → 22; vendor-bundle code-split.

### Fixat
- Hundratals buggfixar över flera kodaudits (v1–v4), bl.a. IDOR-härdning,
  en render-loop i ärendeformuläret, FTS5-triggers, e-post-deduplicering och
  diverse export-/UX-buggar. Senast: kommentar-editorn tömdes inte efter spar,
  och `schema.sql` kraschade startup på äldre databaser.

### Säkerhet
- **Privilege escalation via API-nycklar stängd.** En nyckel scopad `read`,
  bunden till en administratör, kunde nå samtliga admin-skyddade endpoints —
  däribland `GET /api/backup`, som laddar ner hela databasen inklusive
  hemligheter. En nyckel kan heller inte längre mynta en nyckel med scope den
  själv saknar.
- **Spårbarhet för administrativa åtgärder.** `audit_log` har ett nytt fält för
  vilken API-nyckel som utförde åtgärden, backup-routerna loggar (de gjorde det
  inte alls tidigare), och granskningsloggen visar nyckelns härkomst.
  Restore-loggen skrivs i den återställda databasen — annars hade just den
  åtgärd som raderar historiken varit den enda utan spår.
- Återkommande säkerhetsaudits; fail-closed-validering av `JWT_SECRET`/
  `CSRF_SECRET` (saknad eller < 32 tecken stoppar start), CSRF-skydd, SSRF-skydd,
  rate-limits, parametriserad SQL med allow-listade kolumnnamn.
- CI-härdning: Dependabot (veckovis) + `scripts/audit-check.mjs`-gate (allowlist
  med skriven motivering och expiry-datum per undantag), samt verkställd
  coverage-ratchet i CI.

## [1.5] – 2026-04-06
## [1.4] – 2026-04-05
## [1.2] – 2026-03-29
## [1.1] – 2026-03-29
## [1.0] – 2026-03-22

Tidiga releaser med kärnan på plats: ärendehantering med full livscykel,
kunskapsbas, multi-user med roller, samt de första AI-, tidsrapporterings- och
faktureringsfunktionerna. Detaljerad changelog infördes från och med
[Orutinerat] ovan.

[Orutinerat]: https://github.com/Antonk123/it-system/compare/v1.5.0...HEAD
[1.5]: https://github.com/Antonk123/it-system/compare/v1.4...v1.5.0
[1.4]: https://github.com/Antonk123/it-system/compare/v1.2...v1.4
[1.2]: https://github.com/Antonk123/it-system/compare/v1.1...v1.2
[1.1]: https://github.com/Antonk123/it-system/compare/v1.0...v1.1
[1.0]: https://github.com/Antonk123/it-system/releases/tag/v1.0

## Under utveckling — Mina ärenden i Navet

- En separat användarvy kan visa egna felanmälningar, publika svar och bilagor.
  Användaren kan svara och komplettera ett öppet ärende. Aktiveras separat per miljö.

- När användaren svarar i Navet får tilldelad handläggare mejl och push enligt befintliga inställningar. Omsändning av samma svar ger ingen dubbel notis.
