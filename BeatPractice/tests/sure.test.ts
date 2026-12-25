import { isSure } from "../src/utils/trackLookup";

let failed = 0;
const t = (name: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed++; };
// "Sarah_Brightman_Anytime_Anywhere_adagio_tomaso_albinoni_SkySound7": 4 of 8 words, the whole answer is in the name
t("a long name with the whole answer in it is sure", isSure({ exact: false, covered: 0.5, extra: 0, score: 1, matched: 4 }));
t("two words out of many are not enough", !isSure({ exact: false, covered: 0.4, extra: 0, score: 1, matched: 2 }));
t("two close answers: the person decides", !isSure({ exact: false, covered: 0.5, extra: 0, score: 1, matched: 4 }, { score: 0.9 }));
if (failed) process.exit(1);
console.log("ALL PASSED");
