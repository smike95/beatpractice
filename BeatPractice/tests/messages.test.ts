import { errorText, msg, setMessageLang } from "../src/utils/messages";

let failed = 0;
const t = (name: string, got: string, want: string) => { console.log(`${got === want ? "PASS" : "FAIL"} ${name}: ${got}`); if (got !== want) failed++; };
t("video without sound", errorText("Cannot read the sound of this video file: no audio"), msg("videoSound"));
t("short file", errorText("Cannot decode this file (or it is shorter than 1 second)."), msg("decode"));
t("no beat", errorText("Could not find a steady beat in this song."), msg("noBeat"));
t("unknown analysis error", errorText("Analysis failed: bad alloc"), msg("analysis"));
t("unknown text keeps the fallback", errorText("???", "openFailed"), msg("openFailed"));
setMessageLang("en");
t("english", msg("loopShort"), "A loop cannot be shorter than 1 bar");
if (failed) process.exit(1);
console.log("ALL PASSED");
