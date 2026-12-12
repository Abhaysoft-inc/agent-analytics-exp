---
name: Agent Analytics
description: A reception-desk visitor register for AI crawlers and agents.
colors:
  ground: "#f4f5f7"
  panel: "#ffffff"
  panel-raised: "#f8f9fb"
  rule: "#e3e6ec"
  rule-soft: "#eceef2"
  ink: "#1d2433"
  ink-secondary: "#5d6678"
  ink-faint: "#8a92a3"
  ballpoint-blue: "#2445c9"
  ballpoint-blue-deep: "#1c37a6"
  ballpoint-wash: "#eef1fc"
  register-violet: "#6b3fa0"
  good: "#1f7a4d"
  good-wash: "#e3f3ea"
  warning: "#8f6110"
  warning-wash: "#fbf0dc"
  critical: "#b42318"
  critical-wash: "#fbe7e5"
  serious: "#b54708"
  series-training: "#3b5bdb"
  series-search: "#0f9d8a"
  series-live-fetch: "#e8590c"
  series-agent: "#7b4fc9"
  series-other: "#c99a1e"
  series-undeclared: "#d6409f"
typography:
  headline:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "25px"
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  figure:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 800
    lineHeight: 1.15
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  title:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum"
  label:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
  stamp:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 800
    letterSpacing: "0.04em"
  data:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "11.5px"
    fontWeight: 400
rounded:
  stamp: "4px"
  chip: "6px"
  control: "8px"
  panel: "12px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "14px"
  lg: "18px"
  xl: "30px"
components:
  button-primary:
    backgroundColor: "{colors.ballpoint-blue}"
    textColor: "{colors.panel}"
    rounded: "{rounded.control}"
    padding: "7px 13px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.ballpoint-blue-deep}"
  button:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "7px 13px"
    height: "36px"
  nav-link-current:
    backgroundColor: "{colors.ballpoint-wash}"
    textColor: "{colors.ballpoint-blue}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  panel:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.panel}"
    padding: "18px 20px"
  stamp:
    textColor: "{colors.register-violet}"
    typography: "{typography.stamp}"
    rounded: "{rounded.stamp}"
    padding: "0 7px"
  pill-good:
    backgroundColor: "{colors.good-wash}"
    textColor: "{colors.good}"
    rounded: "{rounded.pill}"
    padding: "2px 9px"
  pill-critical:
    backgroundColor: "{colors.critical-wash}"
    textColor: "{colors.critical}"
    rounded: "{rounded.pill}"
    padding: "2px 9px"
---

# Design System: Agent Analytics

## Overview

**Creative North Star: "The Visitor Register"**

Every AI visitor signs in at the front desk. The register records who it is, which company sent it, its purpose of visit, and whether its ID checked out. This sign-in is the metaphor for the whole interface. It is a working dashboard first: a white sidebar, ruled tables, figures and charts in standard controls. The world shows up in a few details, never in the layout.

The surface is light and calm by default, for a few-minute daily glance and for screenshots shown to clients. Density is moderate. Tables carry most of the information, and figures summarise it above them. Dark mode is a designed second theme, not an inversion.

The user ruled out gradients. The look comes from solid colour, rules and type.

**Key Characteristics:**
- A cool grey ground with white panels separated by 1px rules. There are no drop shadows on resting surfaces.
- Ballpoint blue is the only action and selection colour.
- Register violet belongs to one mark: the purpose-of-visit stamp.
- Every status pairs an icon and a word with its colour.
- Numbers are tabular throughout.

## Colors

The palette is restrained: tinted neutrals, one blue accent, one violet mark, a status set, and a validated six-colour chart series.

### Primary
- **Ballpoint Blue** (#2445c9): primary buttons, the current navigation item, links and focus rings. In dark mode it is #7d94f0.

### Secondary
- **Register Violet** (#6b3fa0): only the purpose-of-visit stamp's border and text. In dark mode it is #b597ea.

### Neutral
- **Desk Grey** (#f4f5f7): the page ground.
- **Card White** (#ffffff): panels, the sidebar and inputs.
- **Raised White** (#f8f9fb): row hover, segmented-control track and code blocks.
- **Ruling** (#e3e6ec) and **Soft Ruling** (#eceef2): panel borders and table row rules.
- **Ink** (#1d2433), **Secondary Ink** (#5d6678) and **Faint Ink** (#8a92a3). Faint ink is used only for placeholders and select chevrons, never for text that must be read.

### Status
- **Good** (#1f7a4d on #e3f3ea): verified, read robots.txt first, human.
- **Warning** (#8f6110 on #fbf0dc): no published check, errors, suspicious.
- **Critical** (#b42318 on #fbe7e5): spoofed, hidden bot, disallowed, impostor counts.
- **Serious** (#b54708): likely-agent sessions.

### Chart series
The series always run in this order, and their colours follow the purpose, never the rank: Training #3b5bdb, Search index #0f9d8a, Live fetch #e8590c, Agent #7b4fc9, Other #c99a1e, Undeclared #d6409f. The dark set is #6d8cf0, #26a690, #e8692a, #a07ee6, #c4962a, #e868b4. Both sets pass the palette validator's lightness, chroma and colour-blind checks. The light ochre is under 3:1 against white, so charts always ship with a legend and a table view.

### Named Rules
**The One Ink Rule.** Ballpoint blue marks what you can act on or what is selected. It is never decoration, never a chart series by default, and never a status.

**The Stamp Rule.** Violet appears only on the purpose-of-visit stamp. If something else wants violet, it wants a different colour.

## Typography

**Body and display font:** Hanken Grotesk, self-hosted as a variable woff2, with a system-ui fallback.
**Data font:** JetBrains Mono, only for paths, IPs, user agents and code.

**Character:** A friendly, sturdy grotesk that reads like the printed headings of a well-run office register. The mono face is kept for the literal strings a bot requested.

### Hierarchy
- **Headline** (800, 25px, 1.2, -0.02em): the view title in the top bar.
- **Figure** (800, 32px, -0.02em, tabular): headline numbers.
- **Title** (700, 16px): panel headings.
- **Body** (400, 14px, 1.5, tabular): tables and prose. Notes stay within the panel measure.
- **Label** (600, 12px): table headers and navigation group names, in sentence case and never tracked uppercase.
- **Stamp** (800, 11px, 0.04em, uppercase): only the purpose-of-visit stamp.

### Named Rules
**The No Eyebrow Rule.** Headings stand alone. No kicker or small label sits above them.

## Layout

There is a 236px sticky white sidebar and a fluid main column with 22px/30px padding. Views stack panels with an 18px gap. The overview splits into a main column and a 360px right column. Figures sit in a four-column row that becomes two columns under 1180px and on phones. Two-up panel grids become one column under 900px. Under 900px the sidebar becomes an off-canvas drawer opened from a menu button, with a scrim behind it. Grids align panels to the top, so a short panel never stretches to match a tall neighbour.

## Elevation & Depth

Resting surfaces are flat: depth comes from the ground and panel tonal step plus 1px rules. Only floating layers have shadows.

### Shadow Vocabulary
- **Pop** (`box-shadow: 0 8px 24px rgba(23,31,51,.14), 0 2px 6px rgba(23,31,51,.08)`): tooltips, toasts and the mobile drawer.
- **Pressed tab** (`box-shadow: 0 1px 2px rgba(23,31,51,.1)`): the selected segment in a segmented control.

## Shapes

- Panels have a 12px radius.
- Controls and nav items have an 8px radius.
- Route stops and chips have a 6px radius.
- Stamps have a 4px radius, an outline and a -2deg rotation.
- Status pills are fully rounded.
- Chart bars have 4px rounded data ends and a 2px gap between stacked segments.

## Components

- **Purpose-of-visit stamp:** a violet 1.5px outline, uppercase 11px/800 text and a -2deg rotation. Labels: Training, Search index, User question, Acting for user, Other, Undeclared.
- **ID check:** an icon plus a word, with the method in small secondary ink. ✓ Verified (IP list, Reverse DNS or Signature) in good green, ? No check published in warning, ✕ Spoofed in critical, and an eye-off icon with Hidden bot in critical.
- **Route:** the pages read in order, shown as mono chips joined by 16px hairline hops. robots.txt gets a good tint, disallowed pages a critical tint with an ✕, and errors a warning tint. Long routes collapse behind "+N more".
- **Figure:** a panel with a label, a figure and a delta line. The delta arrow is coloured by whether the change is good news.
- **Note:** a full-bordered box with a leading info or alert icon. Demo notes take the blue wash and warnings the warning wash. There is never a side stripe.
- **Tables:** 12px/600 secondary headers, 1px soft row rules, right-aligned tabular numbers, and keyboard-focusable clickable rows.
- **Buttons:** a white bordered default, ballpoint primary, ghost, a critical-text danger button, and a 30px small size. Each has hover, active, focus and disabled states.

## Do's and Don'ts

- **Do** label every inference: likely questions, citation clicks and likely agents.
- **Do** pair every status colour with an icon and a word.
- **Do** keep tables in fixed column order across refreshes.
- **Don't** use gradients, glass, or shadows on resting panels.
- **Don't** use violet for anything but the stamp, or blue for anything but actions and selection.
- **Don't** put a number on every chart mark. Use the legend, hover tooltips and the table view.
