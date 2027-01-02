import { calendarReview } from "./calendarReview.js";
import en from "./en.js";
import uk from "./uk.js";
import ru from "./ru.js";

export const LOCALES = { en: { ...en, ...calendarReview.en }, uk: { ...uk, ...calendarReview.uk }, ru: { ...ru, ...calendarReview.ru } };
export default LOCALES;
