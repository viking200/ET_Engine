// Static content of the profile entry screen: brand, tagline, feature blocks, and the inline SVG art. Plain data so it
// is unit-tested and the markup in main.ts stays free of literals. The SVG strings are constants written here (never
// built from user input), are decorative (`aria-hidden`), and take every colour from the theme tokens in style.css
// (`currentColor` for icons, classes for the card motif), so Light and Dark both work. No numbers or amounts appear
// in the art, and the public copy stays currency-neutral: structure only.

/** The product name, shown as a two-tone wordmark (`BRAND_FIRST` in the text colour, `BRAND_SECOND` in the accent). */
export const BRAND_FIRST = "Card";
export const BRAND_SECOND = "Ledger";
export const BRAND_NAME = `${BRAND_FIRST}${BRAND_SECOND}`;

export const ENTRY_TAGLINE = "Your cards, statement cycles and rewards, tracked with exact precision and kept on your device.";

export type FeatureIcon = "precision" | "cycles" | "privacy";
export interface EntryFeature { icon: FeatureIcon; title: string; text: string }

/** The three feature blocks of the showcase. */
export const ENTRY_FEATURES: readonly EntryFeature[] = [
  { icon: "precision", title: "Zero-Drift Minor-Unit & Reward Math",
    text: "Every transaction amount, cashback cap, and refund clawback is computed in exact integer minor units—never lost to floating-point rounding." },
  { icon: "cycles", title: "Statement Cycles & Split EMIs on Autopilot",
    text: "Transactions align automatically with each card's billing cutover, spreading multi-month EMIs into the exact cycles they hit." },
  { icon: "privacy", title: "100% Local-First Privacy",
    text: "All card activity and ledger state stay stored locally on your device—no cloud accounts, no remote tracking." },
];

const ICON_OPEN = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';

/** 24x24 line icons, drawn with `currentColor`. */
export const FEATURE_ICONS: Record<FeatureIcon, string> = {
  // a calculator (exact arithmetic)
  precision: `${ICON_OPEN}<rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/></svg>`,
  // a calendar with two installment ticks
  cycles: `${ICON_OPEN}<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4M8 14.5h2.5M13.5 14.5H16"/></svg>`,
  // a padlock (stays on this device)
  privacy: `${ICON_OPEN}<rect x="5" y="10.5" width="14" height="10" rx="3"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2.5"/></svg>`,
};

/** A stylised card (chip, contactless waves, abstract number bars, and an original dual-chevron network emblem),
 *  a billing-cycle ring, and a row of EMI installment pills (the first three filled). The emblem is two plain
 *  geometric chevrons: it only evokes domestic card networks and copies no logo. Coloured by the `.motif-*` classes
 *  in style.css. */
export const CARD_MOTIF_SVG = '<svg class="motif-svg" viewBox="0 0 360 236" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">'
  + '<defs><linearGradient id="motif-card" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="motif-stop-a"/><stop offset="1" class="motif-stop-b"/></linearGradient></defs>'
  + '<g transform="translate(12 0)">'
  + '<rect class="motif-back" x="46" y="8" width="292" height="160" rx="16" transform="rotate(5 192 88)"/>'
  + '<rect class="motif-front" x="22" y="22" width="292" height="160" rx="16" fill="url(#motif-card)"/>'
  + '<rect class="motif-chip" x="44" y="56" width="38" height="28" rx="7"/>'
  + '<path class="motif-line" d="M44 70h38M63 56v28"/>'
  + '<path class="motif-line" d="M98 62c7 5 7 16 0 22M108 58c10 8 10 24 0 32"/>'
  + '<rect class="motif-bar" x="44" y="114" width="54" height="9" rx="4.5"/>'
  + '<rect class="motif-bar" x="106" y="114" width="54" height="9" rx="4.5"/>'
  + '<rect class="motif-bar" x="168" y="114" width="54" height="9" rx="4.5"/>'
  + '<rect class="motif-bar" x="230" y="114" width="54" height="9" rx="4.5"/>'
  + '<rect class="motif-bar" x="44" y="142" width="88" height="8" rx="4"/>'
  + '<g class="motif-emblem" transform="translate(262 140)"><path class="motif-chevron" d="M0 2l13 13L0 28"/><path class="motif-chevron soft" d="M17 2l13 13L17 28"/></g>'
  + '<g transform="translate(270 70)"><circle class="motif-ring" r="18"/><circle class="motif-arc" r="18" transform="rotate(-90)" stroke-dasharray="70 114"/></g>'
  + '<rect class="motif-seg" x="22" y="204" width="44" height="14" rx="7"/>'
  + '<rect class="motif-seg" x="74" y="204" width="44" height="14" rx="7"/>'
  + '<rect class="motif-seg" x="126" y="204" width="44" height="14" rx="7"/>'
  + '<rect class="motif-seg off" x="178" y="204" width="44" height="14" rx="7"/>'
  + '<rect class="motif-seg off" x="230" y="204" width="44" height="14" rx="7"/>'
  + '<rect class="motif-seg off" x="282" y="204" width="44" height="14" rx="7"/>'
  + '</g></svg>';
