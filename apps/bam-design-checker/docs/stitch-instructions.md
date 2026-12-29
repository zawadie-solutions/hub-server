# BAM Design Checker: instructions for Google Stitch

## How to use this file

1. Start a new Stitch project for a **web** app.
2. Upload `hub-server/public/images/zawadie-logo.png`. A screenshot of the signed-in hub home page also helps Stitch match it.
3. Paste **Prompt 0** first, then Prompts 1 to 7 one at a time, in the same project.
4. After each screen, check it against "Check each screen" at the end.
5. Export each screen and save it as `apps/bam-design-checker/docs/design/<screen-name>/code.html` and `screen.png`, using the screen name given with each prompt.

Do not upload the BAM guideline or real BAM designs to Stitch. The prompts use invented sample content, and the repository that stores the exports is public.

## Prompt 0: the design system

```text
Design a web app called "BAM Design Checker". It is one tool inside an existing internal
product, the "Zawadie AI Hub", and must look like part of it. A social media team uploads a
draft graphic, and the app says how well it follows the brand guideline and how to fix it.

Use exactly this design system on every screen:
- Font: Plus Jakarta Sans (400, 500, 600, 700). Headings 700, slightly tight letter spacing.
- Page background #F8FAFC, cards #FFFFFF, borders 1px #E2E8F0.
- Text #1E293B, secondary text #475569, hint text #64748B (never lighter).
- Accent magenta #E51A5A, hover #C8134C. Soft accent fill #FDECF1, soft border #FBD2E0,
  text on soft fill #8F0D38.
- Success: text #065F46 on #D1FAE5. Warning: text #8A6008 on #FDF3D9.
  Error: text #991B1B on #FEE2E2. Neutral: #475569 on #F1F5F9.
- Radius: 8px buttons and inputs, 12px small cards, 20px panels. Very soft shadows.
- Buttons: primary solid magenta; secondary soft magenta fill; ghost with a grey border.
- Status pills: fully rounded, small bold text, always an icon plus a word.
- Line icons. Light theme only. Content column at most 1080px, centred, generous spacing.

Top bar on every screen (white, bottom border, sticky): the Zawadie logo with "Zawadie AI Hub"
on the left; links "Solutions" and, for admins, "Admin"; on the right the user's email, a round
initial avatar and a ghost "Sign out" button.
Under it, the tool's title "BAM Design Checker" with three tabs: "New check", "History", "Rules".
The active item uses the soft magenta fill.
Footer: small logo, "Zawadie Solutions Hub", copyright, "Internal enterprise software for
authorized personnel only."

Every screen must work on a 360px phone and on desktop, and meet WCAG 2.1 AA contrast.
Do not add features, menus, charts, notifications, settings or profile pages that I don't ask for.
```

## Prompt 1: New check (`new_check`)

```text
Screen "New check". Two columns on desktop, one on mobile.
Left: a large drag-and-drop upload area, "Drop a PNG or JPG here, or choose a file",
with the hint "One image, up to 10 MB".
Right: a "Format" choice as selectable cards, each with a small shape preview and pixel size:
"Instagram or Facebook feed, 1080x1350 or 1080x1080", "Story, Reel cover or TikTok, 1080x1920",
"Facebook link image, 1200x630". Below, a primary button "Check design" and a note:
"Advice only. A person makes the final decision."

Show these states: (a) empty, button disabled; (b) image chosen, with preview, file name, size
and "Remove"; (c) checking, with a progress indicator and "This can take up to a minute";
(d) error: wrong file type or too large; (e) unavailable: "No guideline rules are published yet"
and (f) "The monthly AI limit has been reached".
```

## Prompt 2: Check result (`check_result`)

```text
Screen "Check result". Left: the uploaded graphic in a card (use an invented toy-shop
promotion), with file name, format and pixel size.
Right: a large verdict banner with icon and word, then a one-line count such as
"2 fixes, 1 warning, 6 passed". Below, three groups:
"Fix before publishing" (red), "Warnings" (amber, including "Could not tell"), "Passed"
(green, collapsed). Each finding has the area name (for example Logo, Colour, Typography,
Voice), the requirement in one sentence, "What we saw", and "How to fix".
Buttons: "Copy summary", "Download summary", "Check another design".
A small line: "Checked against rules version 3 on 18 Dec 2026".
Show all three verdicts: "Aligned" (green), "Partially aligned" (amber), "Non-aligned" (red).
Use invented rules and findings.
```

## Prompt 3: History (`history`)

```text
Screen "History": the whole team's checks, newest first. A filter "All checks / Mine" and a
verdict filter. Each row: thumbnail, file name, format, who checked it, date, verdict pill,
number of comments. Rows open the check. On mobile, rows become stacked cards.
Show loading, empty ("No checks yet", with a "New check" button) and error states.
```

## Prompt 4: Check with peer review (`check_review`)

```text
Screen "Check detail": the same layout as "Check result", with who checked it and when,
and below it a "Peer review" section: a list of comments (avatar, name, time, text) and a box
with a "Add comment" button. No approve or reject buttons.
The owner and admins also see a ghost red "Delete check" button with a confirmation dialog.
```

## Prompt 5: Rules, read only (`rules_read`)

```text
Screen "Rules" for a normal user. A header "Version 3, published 12 Dec 2026". Rules grouped
by area (Logo, Clear space, Colour, Typography, Voice, Trademarks, AI content, Legibility,
Safe zones). Each rule shows its text and a tag "Required" or "Advisory". A "Colours" card with
swatches and hex codes, and a "Sizes" table. No edit controls. Show an empty state:
"No rules published yet. The guideline manager can upload a guideline." Use invented rules.
```

## Prompt 6: Rules, guideline manager (`rules_manage`)

```text
Screen "Rules" for the guideline manager. Three steps shown clearly:
1. "Upload guideline": PDF upload, up to 50 MB, with a "Reading the guideline, this can take a
few minutes" progress state and an error state with "Try again".
2. "Review draft": the drafted rules grouped by area, each editable (text, area, "Required" or
"Advisory"), with delete and "Add rule"; editable colour swatches and a sizes table.
A banner: "This is a draft. Checks still use version 3."
3. "Publish version 4": primary button with a confirmation dialog, plus "Save draft" and
"Discard draft".
Also a small list of earlier versions with dates and who published them.
```

## Prompt 7: Admin page addition (`hub_admin`)

```text
The existing hub "Admin" page, "Team access". Keep its layout: a panel "Invite team member"
(email field, role choice Employee or Admin, checkbox pills for solution access, button
"Send invite") and a panel "All accounts" (table: Email, Role, Status, Solutions access, Remove).
Add only this:
- In the invite form, when "BAM Design Checker" is ticked or the role is Admin, a checkbox
  "Manages the BAM guideline" with the hint "Only one person. Choosing them replaces
  <current manager>."
- In the accounts table, a "Guideline manager" pill on the current manager with a "Remove role"
  link, and "Make guideline manager" on other rows with access, with a confirmation dialog.
```

## Check each screen

- Same top bar, tabs, font and colours as Prompt 0.
- Verdicts and statuses are written in words, not shown by colour alone.
- No invented features: no approval buttons, charts, scores, notifications, side bar or dark mode.
- A mobile version exists and nothing scrolls sideways.
- Only invented content, no real BAM material.

If a screen drifts, reply in Stitch with: "Keep the design system from my first message.
Remove anything I did not ask for." and name what to change.
