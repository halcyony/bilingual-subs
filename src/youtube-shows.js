// IMDb numbers for Cinema shows whose imported file has none, so human English
// can be searched. A number from the file always wins over this map.
// Only confirmed numbers go here: a page or record that names the same show,
// year (within 1) and maker.
//
// The three below were looked up on imdb.com on 2026-12-25 (name, year, cast).
//
// TODO: not confirmed, still without a number (year as the file gives it):
//   huayu-t100430  包青天之七侠五义 (2009)
//   huayu-t108222  杨贵妃 (2000)
//   huayu-t109087  满清十三皇朝2 (1988)
//   huayu-t109894  包青天 (1995)
//   huayu-t112038  大内群英续集 (1980)
//   huayu-t32857   侠客行 (1989)
//   huayu-t7641    施公奇案II (2010)
//   huayu-t8057    状王宋世杰 (1997)
//   huayu-t88635   帝女花 (2003)
//   huayu-t91064   蜀山奇侠之仙侣奇缘 (1991)
//   huayu-t94068   碧血剑 (2000)
//   huayu-t98326   我本善良 (1990)
export const SHOW_IMDB = {
  'huayu-t3017': 'tt9544742', // 施公奇案 (2006)
  'huayu-t41464': 'tt12833836', // 隔世追凶 (2004)
  'huayu-t80935': 'tt10662838', // 射雕英雄传 (1994)
};

/** The show's IMDb number: the imported file's own, else the map's, else null. */
export const showImdb = (id, show) => [show?.imdb, SHOW_IMDB[id]].find((n) => /^tt\d+$/.test(n || '')) || null;

// Every imported show is a TVB drama. These three play with a Mandarin
// soundtrack on YouTube, the rest in Cantonese (the Cinema add-on's own list,
// data/youtube.json): it decides how names are spelled in English.
const MANDARIN = new Set(['huayu-t7828', 'huayu-t108222', 'huayu-t9140']);
export const spokenIn = (id) => (MANDARIN.has(id) ? 'mandarin' : 'cantonese');
