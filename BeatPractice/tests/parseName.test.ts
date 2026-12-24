import { parseFileName } from "../src/utils/trackLookup";

let failed = 0;
function has(name: string, artist: string, title: string) {
  const ok = parseFileName(name).slice(0, 4).some((c) => c.artist === artist && c.title === title);
  console.log(`${ok ? "PASS" : "FAIL"} ${name} -> ${artist} / ${title}`);
  if (!ok) failed++;
}
has("Gorillaz-Feel_Good_Inc", "Gorillaz", "Feel Good Inc");
has("Gorillaz-Clint_Eastwood-spaces.im", "Gorillaz", "Clint Eastwood");
has("Marilyn_Manson_-_The_Beautiful_People", "Marilyn Manson", "The Beautiful People");
has("Sarah_Brightman_Anytime_Anywhere_adagio", "Sarah Brightman", "Anytime Anywhere adagio");
has("Metallica - Master Of Puppets", "Metallica", "Master Of Puppets");
has("twenty-one-pilots-heathens", "twenty one pilots", "heathens");
if (failed) process.exit(1);
console.log("ALL PASSED");
