// Suggestions for a reward rule's name. Pure (no DOM). Any text is accepted as a name: these only save typing.

/** Listed when the box is empty. */
export const DEFAULT_RULE_NAMES: readonly string[] = ["Online Shopping", "Dining", "Travel", "Fuel", "Utilities & Bills", "Rent"];

/** Everything typing is matched against. One label per distinct kind of spend: no synonyms of an existing one. */
export const RULE_NAME_POOL: readonly string[] = [
  ...DEFAULT_RULE_NAMES,
  "Shopping", "In-Store Shopping", "Fashion & Apparel", "Electronics & Gadgets", "Groceries & Supermarkets",
  "Quick Commerce", "Beauty & Personal Care", "Home & Furniture", "Jewellery & Gold", "Books & Stationery",
  "Pharmacy & Healthcare", "Pet Supplies", "Baby & Kids", "Food Delivery", "Cafes & Bakeries", "Movies & Events",
  "Gaming & Apps", "Streaming & Media", "Online Travel Booking", "Flights", "Hotels & Stays", "Rail & Bus",
  "Cabs & Commute", "Metro & Public Transit", "Tolls & FASTag", "International Spend", "Airport Lounge & Forex",
  "Bills & Recharges", "Broadband & Mobile", "Insurance", "Subscriptions & Memberships", "Education & Courses",
  "Government & Taxes", "Wallet Loads", "Bank Transfers", "Base / Default Spend",
  "Fitness & Gym", "Home Repair & Services", "Vehicle Service & Repairs", "Donations & Charity",
];

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Empty box -> the six defaults; otherwise every pool name containing the text, whatever its case. */
export function ruleNameSuggestions(text: string): string[] {
  const t = norm(text);
  return t ? RULE_NAME_POOL.filter((n) => norm(n).includes(t)) : [...DEFAULT_RULE_NAMES];
}
