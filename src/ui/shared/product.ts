/** Product name used for the page title and the manifest (not user copy; see the bank). */
export const PRODUCT_NAME = "Focus Buddy";

// TODO(later): these strings still live outside src/core/messages/messages.json. They are
// all manifest or <title> text, which needs _locales/ + __MSG_*__ to come from a bank, so
// they cannot simply be moved; that is its own task.
//  - src/ui/shared/product.ts            PRODUCT_NAME "Focus Buddy". Day 13 retired its
//    use as the side panel's <h1>: every panel heading now comes from the bank. The
//    options and intervention pages still show it as their <h1> until their own days.
//  - src/ui/{sidepanel,intervention}/index.html  <title>Focus Buddy</title>
//  - src/ui/options/index.html           <title>Focus Buddy settings</title>
//  - src/offscreen/offscreen.html        <title>Focus Buddy audio</title> (not user-visible)
//  - src/manifest.json                   "description"
//  - src/manifest.json                   commands.mute-and-pause.description
//  - src/manifest.json                   action.default_title (already equal to bank
//    tooltip.none; check-manifest.mjs enforces this)
