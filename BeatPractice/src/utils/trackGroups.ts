import type { PlaylistItem } from "../types";

/** Not analysed yet (a pack brings its analysis with it): such a track is still to be worked through. */
export const isNotAnalysed = (it: PlaylistItem) => it.trackInfo.originalBpm <= 0 && !/\.beatpack$/i.test(it.path);

/** The order of the list on the screen (and of previous / next): first the tracks still to be analysed, then the analysed ones; inside each the given order stays. */
export const groupTracks = (list: PlaylistItem[]) => [...list.filter(isNotAnalysed), ...list.filter((it) => !isNotAnalysed(it))];
