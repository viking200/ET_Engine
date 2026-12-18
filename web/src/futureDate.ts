// Soft warning for a transaction / payment date after today. It informs only: future dates are saved as entered.
// Pure (no DOM). Dates are ISO YYYY-MM-DD, so they compare as strings.
export const FUTURE_DATE_NOTE = "This date is in the future. You can still save it; your statement totals will count it once that date arrives.";

export const futureDateNote = (date: string, today: string): string | null => (date && date > today ? FUTURE_DATE_NOTE : null);
