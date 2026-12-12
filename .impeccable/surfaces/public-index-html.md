---
version: 1
slug: "public-index-html"
primary_target: "public/index.html"
related_targets: ["public/static/app.js","public/static/styles.css"]
---

# Surface: Agent Analytics dashboard (public/index.html)

Mode: Operate. Daily few-minute glance by a growth/SEO operator, often screenshotted for clients.
Job: see AI visibility first (live fetches, likely questions, AI clicks, citations), then trust (ID checks), then problems (impostors, robots.txt).
Constraints: no build step, plain ES modules; self-hosted fonts only; refresh every 5 minutes; light and dark themes; status never by colour alone; charts have a table view.
Chosen sketch: .impeccable/mocks/decision/model-pick.html (Visitor Register).

## Direction contract

THESIS: Every AI visitor signs in at the reception desk: who it is, which company sent it, its purpose of visit, and whether its ID checked out. Refuses the anonymous dashboard where bots are faceless counts in a line chart.

OWN-WORLD: The ground is cool grey #f4f5f7 with white ruled panels, 1px borders and no shadows. Ink is #1d2433, and ballpoint blue #2445c9 is the only action and selection colour. Register violet #6b3fa0 owns the purpose-of-visit stamp. ID checks are green ✓, amber ? and red ✕, always with an icon and a word. Type is Hanken Grotesk with tabular figures, and JetBrains Mono is used only for paths and IPs. Panels have a 12px radius. There are no gradients.

STORY: The operator opens Overview and reads four figures against the previous period. They scan today's register, then read the likely questions. Next they drill into Questions, Citations or Journeys. Finally they screenshot a view for a client, which makes sense without explanation.

FIRST VIEWPORT:
- A white 236px sidebar holds the brand, then grouped navigation with live counts: AI visibility (Overview, Questions, Citations, AI referrals), Visitors (Register, Journeys, Impostors, Agent sessions) and Site (Pages, robots.txt, Setup).
- The top bar holds the H1 "Today at the desk" with site and date-range selects on the right.
- Below it is a row of four figure panels.
- Below that, the Visitor register table fills the main column, with Likely questions in a 360px right column.

SIGNATURE: The purpose-of-visit rubber stamp is a violet outlined label at -2deg. It marks a visitor's purpose everywhere it appears, together with the ID-check column.

FORM: IMPECCABLE'S PICK, position 1 on my grounded list; seed:2c4025012f60a576

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
