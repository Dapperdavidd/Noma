# Accessibility

NOMA is used outdoors, on a phone, in bright sunlight, by people who are about
to make one of the largest financial decisions of their lives. Accessibility
here is not a compliance exercise.

## What is checked automatically

`npm run test:a11y` runs on every change and fails the build. It covers two
different kinds of thing.

**Rule-engine checks (axe-core, WCAG 2.1 A and AA).** Every public page and the
signed-in pages are audited with no serious or critical violations permitted:
contrast, names and labels, roles, form associations, list and table structure.

**Checks a rule engine cannot make.** These are the failures that actually stop
somebody using NOMA, so they are asserted directly:

| What | Why it is here |
|---|---|
| The first tab stop is a working skip link | WCAG 2.4.1. Without it, every page means walking the whole header first |
| Tabbing moves through distinct controls and never gets stuck | A focus trap makes a page unusable by keyboard |
| Every focusable control shows a visible focus ring | A control that is focusable but invisible when focused cannot be operated without a mouse |
| A listing opens and its form fills with the keyboard alone | The core journey, not a static page |
| No sideways scrolling at 320 CSS pixels | WCAG 1.4.10 |
| Text at 200% does not lose content | WCAG 1.4.4 |
| `prefers-reduced-motion` stops every animation and transition | Somebody who gets motion sickness has already told their device |
| One `main`, one `h1`, a unique title, `lang` set, per page | WCAG 2.4.2 and 1.3.1: how a screen-reader user navigates and identifies a tab |
| A form error reaches a live region | An error that is only red is no error at all to somebody who cannot see it |

The contrast work behind these: fourteen brand greys sat between 2.8:1 and
4.3:1 against their own backgrounds and were darkened to meet 4.5:1, each
keeping its hue and saturation and darkened only as far as required. The focus
ring is 3.25:1 on light backgrounds and 3.73:1 on the dark header, so it meets
WCAG 1.4.11 in both places it appears.

## What still needs a person

Automated checks are a floor. They can prove a button has a name; they cannot
tell you whether that name makes sense when it is read aloud out of context, or
whether the order things are announced in matches what the page means. Three
things are genuinely outstanding and should be done on the deployed site, not
locally.

### 1. A screen-reader pass

VoiceOver on iPhone is the one that matters most for NOMA's audience; NVDA on
Windows is the second. Work through, with the screen off or eyes closed:

1. **Find a property.** Open the home page, use the search, change a filter,
   read a result. Does the result count get announced when it changes? Is the
   price read as an amount or as digits?
2. **Read a listing.** Are the move-in costs understandable in the order they
   are announced? Is the approximate-location notice heard, or only seen?
3. **Contact an agent.** Does leaving for WhatsApp and coming back make sense?
4. **List a property.** The pin picker is the hardest part. The map itself is a
   canvas and cannot be read; check that the typed-coordinate path is reachable,
   labelled and sufficient on its own.
5. **An error.** Submit the sign-in form wrongly. Is the error announced without
   moving focus unexpectedly?

Record anything that is confusing rather than only what is broken. "I could
operate it but I did not know what it said" is a finding.

### 2. A keyboard-only day

Unplug the mouse. Use NOMA for an hour as a seeker and as a lister. The
automated test proves focus moves and is visible; it cannot tell you whether
the order is sensible or whether a modal returns focus where you expect.

### 3. Real devices and conditions

Bright sunlight on a mid-range Android, one hand, a slow connection. The
contrast numbers are a model of readability, not readability itself.

## Known limits

- **The map is a canvas.** It cannot be made readable by a screen reader. Every
  map in NOMA is therefore an addition to information that is already present
  as text: the results list is complete without the map, a listing's area and
  address are written out, and a pin can be placed by typing coordinates. The
  map is never the only way to do anything.
- **Third-party map controls.** The renderer draws its own zoom buttons. They
  carry their own labels and are given a visible focus ring by NOMA's styles,
  but their markup is not ours.
