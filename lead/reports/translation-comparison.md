# Translation comparison (v0.9-M14)

Builder-18, 2026-12-18. Every number below comes from real runs of `bin/compare-translation.js` on these real episodes. It runs `src/translate.js` unchanged (120-line chunks, 8 at a time, structured output, effort `low`, the M11 checks). Only the option being tested is changed, in each request on its way out. The raw tables and all samples are in `out/compare-translation/` (gitignored); this report copies them.

Episodes (English file as the add-on picks it):

| Episode | English file | Cues | Characters sent |
|---|---|---|---|
| Hell's Kitchen US S21E01 (`tt0437005:21:1`) | `opensubtitles:7110757` | 1169 | 37,182 |
| Elsbeth S01E01 (`tt26591110:1:1`, no episode given, so S01E01) | `opensubtitles:7641142` (most downloaded English) | 974 | 28,480 |
| 18 Again S01E03 (`tt12846096:1:3`) | `opensubtitles:6746358` | 925 | 24,453 |

Prices used (checked 2026-12-18 at platform.claude.com/docs/en/about-claude/pricing), in US$ per million tokens, input / output: Haiku 5.5 $0.10 / $0.50 (prompts up to 100K tokens), Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20.

## 1. Urgent: the current setup failed on all three episodes

With exactly the settings that run now (`claude-haiku-5-5`, `max_tokens` 8000), **every one of the three translations failed** with `Claude stopped early (max_tokens)`, after paying for it (US$0.029 to 0.037 each).

What happened (checked, from the per-request usage):
- Haiku 5.5 thinks on its own (adaptive thinking is on by default), even at effort `low`. Thinking happened on 19 of the 27 chunks: 6 of 10 on Hell's Kitchen, 7 of 9 on Elsbeth, 6 of 8 on 18 Again.
- A chunk without thinking needs about 4,300 to 5,500 output tokens. With thinking it needs 7,700 to 10,500, which is more than the 8,000 cap. One chunk that stops at the cap throws, and the whole episode fails.
- Hell's Kitchen failed the same way in an earlier test run too (same chunk, lines 841-960).

Inferred, not checked on the server: if the server gets the same answers, translation is failing in production right now for every title that needs it. A failed translation is not cached (`cached()` only stores on success), so every new attempt pays again. The lead can check by searching the server log for `stopped early (max_tokens)`.

Two fixes, both measured below (choosing one is a lead/owner decision; this milestone changed nothing in `src`):
- **A. Raise the cap to 16,000.** All three episodes worked. Side effect seen: 8 parallel requests × 16,000 reserved tokens is over the 80K-a-minute output limit. On 18 Again, 8 requests in a row came back as errors (the type was not recorded in that run; most likely 429) and the SDK's retries got them through. `PARALLEL` would need to come down to about 5.
- **B. Turn thinking off** (`thinking: {type: 'disabled'}`, which Haiku 5.5 accepts at effort `low`). No chunk went above 5,479 tokens, so 8,000 is enough. It is cheaper and faster, but it got more misnumbered answers (see below).

## 2. Results per option

All options except "as now" ran with `max_tokens` 16,000. Cost is from the API's own `usage` numbers. Time is wall clock for the whole episode, including retries. "Asked again" is M11's check (a misnumbered chunk is asked again); "halves" means it failed twice and was split. "Empty" counts lines that ended with no Chinese.

| Episode | Option | Cost US$ | Seconds | Requests | Output tokens | Asked again | Halves | Empty | Failure |
|---|---|---|---|---|---|---|---|---|---|
| Hell's Kitchen | Haiku as now (8000) | 0.0365 | 45 | 10 | 66,033 | 0 | 0 | all | max_tokens |
| Hell's Kitchen | Haiku | 0.0393 | 40 | 10 | 71,693 | 0 | 0 | 0 | |
| Hell's Kitchen | Haiku, thinking off | 0.0292 | 39 | 11 | 50,821 | 1 | 0 | 4 | |
| Hell's Kitchen | Haiku + show notes | 0.0451 | 59 | 11 | 77,885 | 0 | 0 | 0 | |
| Hell's Kitchen | Sonnet 5.5 | 0.5198 | 53 | 10 | 45,105 | 0 | 0 | 0 | |
| Elsbeth | Haiku as now (8000) | 0.0334 | 30 | 9 | 61,127 | 0 | 0 | all | max_tokens |
| Elsbeth | Haiku | 0.0425 | 63 | 11 | 78,042 | 2 | 0 | 0 | |
| Elsbeth | Haiku, thinking off | 0.0271 | 34 | 11 | 47,231 | 2 | 0 | 0 | |
| Elsbeth | Haiku + show notes | 0.0396 | 43 | 10 | 69,161 | 0 | 0 | 0 | |
| Elsbeth | Sonnet 5.5 | 0.4221 | 29 | 9 | 36,601 | 0 | 0 | 0 | |
| Elsbeth | Opus 5.5 | 0.8160 | 37 | 9 | 35,188 | 0 | 0 | 0 | |
| 18 Again | Haiku as now (8000) | 0.0290 | 27 | 8 | 53,024 | 0 | 0 | all | max_tokens |
| 18 Again | Haiku | 0.0306 | 31 | 8 | 56,265 | 0 | 0 | 0 | |
| 18 Again | Haiku, thinking off | 0.0185 | 31 | 8 | 32,058 | 0 | 0 | 0 | |
| 18 Again | Haiku + show notes | 0.0353 | 43 | 9 | 62,070 | 0 | 0 | 0 | |
| 18 Again | Sonnet 5.5 | 0.3696 | 26 | 8 | 31,939 | 0 | 0 | 0 | |

Mean cost per episode: Haiku $0.038, Haiku thinking off $0.025, Haiku + show notes $0.040, Sonnet $0.44, Opus $0.82 (one episode; 1.93 times Sonnet on the same episode). The "about 2 cents per episode" in CLAUDE.md is low: Haiku is 3 to 4 cents, because of its thinking.

Sonnet and Opus did not think on any chunk at effort `low`, so they used fewer output tokens than Haiku. Haiku's thinking roughly doubles its output.

**Option 4, "Haiku + show notes"** (my choice of variant). Before translating, one extra Haiku request reads the whole English episode and writes a 3-sentence summary, one sentence on how people speak, and a glossary of up to 40 names and recurring terms with one fixed Chinese form each. All chunks then get these notes in the system prompt. Because the chunks run in parallel, nothing else keeps them consistent with each other. The notes cost about $0.003 to $0.006 more per episode. The notes it wrote are at the end of each sample section.

**Option 5, DeepL**: not run (no key). It needs the owner to sign up for a DeepL API Free account at deepl.com (DeepL asks for a card to verify the account) and put the key in `DEEPL_API_KEY`; the code already tries DeepL first and falls back to Claude when the allowance runs out. These episodes are 24,000 to 37,000 characters each, so a Free allowance of 500,000 characters a month (the figure I know, not re-checked) covers about 16 episodes a month. That is less than the owner's current rate of about 22 a month, so Claude would still translate some. DeepL takes no show notes, so names would not be kept consistent across episodes (it has a separate glossary feature the code does not use).

## 3. Consistency, punctuation, line length (measured)

Counted over the whole episode with a script. Names: how each option wrote a name, across every line where the English has it.

| Episode | Name | Haiku | Haiku, thinking off | Haiku + notes | Sonnet | Opus |
|---|---|---|---|---|---|---|
| 18 Again | Da Jung | 多静 11, 多政 5, 多贞 3, 多正 1, none 4 | 多正 11, 多贞 6, 多静 3, none 4 | **多晶 23**, none 1 | 多情 12, 多晶 6, 多贞 3, 多静 2, 多정 1 (Korean letter) | - |
| 18 Again | Woo Young | 宇英 16, 宇荣 1 | 宇英 12, 宇永 5 | **宇荣 17** | 宇英 14, 友英 3 | - |
| 18 Again | Dae Young | 大英 10, none 3 | 大英 10, 大荣 2 | **大英 13** | 大荣 12, 大英 1 | - |
| Elsbeth | Elsbeth | 埃尔斯贝斯 13, left in English 3, 2 other forms, none 1 | 埃尔斯贝斯 13, English 5, 艾尔斯贝斯 2 | **埃尔斯贝斯 20** | 艾尔斯贝丝 16, 艾尔斯贝思 1, none 3 | 艾尔斯贝丝 13, 3 other forms, none 1 |
| Elsbeth | Tascioni | 塔西奥尼 20, English 2 | 塔西奥尼 20, English 2 | **塔西奥尼 22** | 塔西奥尼 18 | 塔肖尼 21 |
| Hell's Kitchen | Chef | 主厨 35, 大厨 23 | 主厨 52, 大厨 8 | **主厨 58**, 4 other | 主厨 61, 厨师 2 | - |

Other things counted:
- **Latin (English-alphabet) punctuation**: Sonnet put `!`, `?` or `,` in 447 lines of Hell's Kitchen, 171 of Elsbeth and 315 of 18 Again, although the prompt asks for Chinese punctuation. All Haiku runs and Opus: 0.
- **Korean letters**: Sonnet 1 line, Haiku 2 lines (18 Again). Haiku + notes: 0.
- **English words left in the Chinese line** (3+ letters): Haiku 21 to 26, thinking off 16 to 29, Haiku + notes 9 to 17, Sonnet 8 to 15, Opus 8.
- **Two-speaker dash**: every option mixes `-` and `——`, even within one episode (for example Haiku on Hell's Kitchen: 44 lines with `——`, 206 with `-`). Opus and Sonnet almost always used `-`.
- **Line length on screen** (Chinese characters per line, mean / lines over 20): Elsbeth: Haiku 10.8 / 36, thinking off 10.9 / 38, + notes 10.7 / 28, Sonnet 10.2 / 13, Opus 9.9 / 13. Hell's Kitchen: Haiku 10.7 / 16, + notes 10.7 / 11, Sonnet 10.5 / 6. Sonnet and Opus write shorter lines.

## 4. My judgement per option (judgement, from reading the samples below and the counts above)

- **Haiku 5.5, as now**: fails at the 8,000 cap (section 1). Once it has room, it is accurate on plain lines and reads naturally, though it is sometimes stiff ("这是一道真正的好菜"). Names drift from chunk to chunk (18 Again's heroine gets four spellings), and it leaves some names in English.
- **Haiku 5.5, thinking off**: the cheapest ($0.025) and quickest. It is noticeably worse at keeping each line's words on that line: it fills a fragment line with words from the next one (Hell's Kitchen 113, 245, 408; Elsbeth 554). It also had the most misnumbered chunks and 4 empty lines. Names are as inconsistent as with thinking on.
- **Haiku 5.5 + show notes**: about the same accuracy and naturalness as Haiku, with clearly the best name consistency of all the options, Sonnet and Opus included. It has the fewest English leftovers among the Haiku runs and no misnumbered chunks on any episode. Korean names follow the glossary even where the official Chinese name may differ (it chose 多晶 for Da Jung; I could not check the official Chinese name). The notes request comes before the chunks start, so it adds time: 12 to 19 seconds on two episodes (Elsbeth happened to finish sooner).
- **Sonnet 5.5**: smoother, shorter and more idiomatic lines ("我老家纽约很近", "还故意气我们"), and it keeps fragment lines as fragments best. But it uses Latin punctuation in a third to a half of all lines, one Korean letter slipped through, and names still drift across chunks. At 11 to 12 times Haiku's cost, it gains little a viewer would notice beyond a bit of polish.
- **Opus 5.5** (Elsbeth only): the most natural and concise Chinese of all ("你坑我？", "托德，你搞得定吧？", "我天天放"), with Chinese punctuation and the shortest lines. Names are mostly consistent, but Elsbeth still got 3 other spellings besides the main one. It costs 20 times Haiku. This is the ceiling, not a sensible default.

## 5. Recommendation

1. **Fix the failure first** (not a matter of taste). Either raise `max_tokens` to 16,000 and lower `PARALLEL` to about 5, or turn Haiku's thinking off. My pick is to raise the cap: thinking off saved a third of the cost but made more misnumbered and shifted lines. This changes `src/translate.js`, so it needs a milestone and the owner's go-ahead.
2. **Then use Haiku 5.5 + show notes.** It costs about the same as plain Haiku, keeps names the same across the whole episode (and avoids the Korean-letter and English-leftover slips), and costs a tenth of Sonnet. Not tested: show notes with thinking off.
3. Sonnet or Opus only if the owner wants extra polish on chosen titles. If Sonnet is ever used, its punctuation needs fixing (for example converting `!?,` to Chinese marks after translation).

Monthly cost at the owner's rate. Each episode is translated once, then cached. A month here is 52/12 weeks.

| Option | Per episode | 5 a week (~22/month) | 20 a week (~87/month) |
|---|---|---|---|
| Haiku, thinking off | $0.025 | $0.54 | $2.16 |
| Haiku (cap 16,000) | $0.038 | $0.81 | $3.25 |
| **Haiku + show notes (recommended)** | $0.040 | **$0.87** | **$3.47** |
| Sonnet 5.5 | $0.44 | $9.47 | $37.89 |
| Opus 5.5 (one episode measured) | $0.82 | $17.68 | $70.72 |

The Batch API would halve these prices, but its answers can take minutes to hours, and a viewer is waiting for the subtitle, so it does not fit.

## 6. What was spent and what was not checked

- Spent: US$2.53 in the 17 runs above, plus about US$0.03 to 0.06 in two early test runs of Haiku as now on Hell's Kitchen. Requests still running when those tests failed were not all counted. Total about US$2.6, under the US$3 budget.
- OpenSubtitles: 3 downloads (Hell's Kitchen, Elsbeth, and 18 Again again, because the worktree has its own empty cache).
- Each option ran once per episode. Run-to-run variation was not measured, except for the Hell's Kitchen failure, which happened twice.
- Translations were not checked by a native speaker; the quality judgements are mine.
- Not tested: the combination of show notes and thinking off, Sonnet with `between_tools` thinking, prompt caching (the prompts are small, so savings would be small).
- Not checked: production server logs (whether translations are actually failing there now), and official Chinese names for the 18 Again characters.

## 7. Samples

Fifteen lines per episode, picked by script where the options' Chinese differs most (with a small preference for lines containing a name). They are given as English, then each option's Chinese. "Haiku as now" has no Chinese because it failed. The numbers are cue numbers.

### Hell's Kitchen US S21E01 (opensubtitles:7110757)

**74.** - So fresh and bright-eyed.
- Haiku 5.5: 这么青春洋溢，眼神明亮。
- Haiku 5.5, thinking off: 看起来青春洋溢，眼神明亮。
- Haiku 5.5 + show notes: ——看起来既青春又充满活力。
- Sonnet 5.5: - 那么清新，神采奕奕。

**113.** And come on. You guys had
- Haiku 5.5: 说真的，你们也经历了
- Haiku 5.5, thinking off: 别忘了，你们自己也是一路颠簸才走到这里的，对吧？
- Haiku 5.5 + show notes: 别这样。你们自己的经历也挺刺激的吧？
- Sonnet 5.5: 来吧，你们自己

**176.** - I will do what it takes.
- Haiku 5.5: - 为了赢，我什么都愿意做。
- Haiku 5.5, thinking off: ——我会竭尽所能
- Haiku 5.5 + show notes: - 需要怎么做，我就怎么做。
- Sonnet 5.5: - 我会不惜一切。

**204.** - This is a really good dish.
- Haiku 5.5: - 这是一道真正的好菜。
- Haiku 5.5, thinking off: ——这是一道非常好的菜
- Haiku 5.5 + show notes: - 这真是一道很棒的菜。
- Sonnet 5.5: - 这道菜真的很棒。

**245.** starting from humble beginnings
- Haiku 5.5: 从卑微的起点开始，
- Haiku 5.5, thinking off: 一些最好的餐厅工作过，
- Haiku 5.5 + show notes: 从很普通的起点
- Sonnet 5.5: 我是从小做起的,

**390.** Let's go! - Whoo!
- Haiku 5.5: 加油！ - 呜！
- Haiku 5.5, thinking off: 冲啊！ - 呜！
- Haiku 5.5 + show notes: 走起！呜！
- Sonnet 5.5: 冲啊!- 呜!

**408.** to New York, where I'm from.
- Haiku 5.5: 纽约那么近。
- Haiku 5.5, thinking off: 简直太合我心意了。
- Haiku 5.5 + show notes: 我如鱼得水
- Sonnet 5.5: 我老家纽约很近。

**432.** - It's a scar.
- Haiku 5.5: - 是伤疤。
- Haiku 5.5, thinking off: - 是道疤。
- Haiku 5.5 + show notes: 是疤痕。
- Sonnet 5.5: - 是伤疤。

**454.** on your first introduction.
- Haiku 5.5: 就做这道菜，很有胆量。
- Haiku 5.5, thinking off: (empty)
- Haiku 5.5 + show notes: 真是大胆的选择。
- Sonnet 5.5: 这可是大胆之举。

**507.** - Yeah, it's cooked beautifully.
- Haiku 5.5: - 嗯，火候完美。
- Haiku 5.5, thinking off: 嗯，火候掌握得很好。
- Haiku 5.5 + show notes: 对，火候非常完美。
- Sonnet 5.5: -嗯,煎得很漂亮。

**663.** - Let's go.
- Haiku 5.5: 走起。
- Haiku 5.5, thinking off: ——走起。
- Haiku 5.5 + show notes: 加油！
- Sonnet 5.5: - 冲啊。

**917.** - Rub it in.
- Haiku 5.5: 别落井下石了。
- Haiku 5.5, thinking off: - 别再刺激我了。
- Haiku 5.5 + show notes: 别再刺激我们了。
- Sonnet 5.5: - 还故意气我们。

**925.** - Whoo! - Whoo!
- Haiku 5.5: 呜！呜！
- Haiku 5.5, thinking off: - 呜！ - 呜！
- Haiku 5.5 + show notes: 哇呜！——哇呜！
- Sonnet 5.5: - 哇！ - 哇！

**1019.** Saddle up and get some more.
- Haiku 5.5: 上马，再去干活。
- Haiku 5.5, thinking off: 振作起来，再去拿更多。
- Haiku 5.5 + show notes: 打起精神，再接再厉。
- Sonnet 5.5: 准备好,再去搬一批。

**1104.** - Let's go.
- Haiku 5.5: 走吧。
- Haiku 5.5, thinking off: 来吧。
- Haiku 5.5 + show notes: 走起。
- Sonnet 5.5: - 冲吧。

Show notes written for the "+ show notes" option:

- Summary: This is the premiere of Hell's Kitchen US season 21, set in Los Angeles, where Gordon Ramsay and sous chefs Christina (Red kitchen) and Jason (Blue kitchen) introduce a field of chefs split into a 20-something team and a 40-something team for the 'Battle of the Ages.' The chefs, including Vlad, Alex, Ileana, Sakari, Nicole, Dafne, Charlene, Tara, Cheyenne, O'Shay, Abe, Alejandro, Mindy, Alyssa, Billy, Summer, Brett and Zeus, compete in a signature dish challenge judged by Ramsay and guest Michael Cimarusti, with the winner becoming head chef of the new Hell's Kitchen Caesars Atlantic City. Gene Simmons, Tony Hawk and a monster-truck stunt add celebrity and comic flourishes.
- Register: Casual, high-energy reality-TV English full of slang, interjections and profanity ("hell yeah", "bro", "hella", "damn"), mixed with Ramsay's blunt British-accented kitchen commands and formal address like "Chef" and "Chef Ramsay"; translate into lively, colloquial Mandarin with "厨师"/"主厨" honorifics and keep the crude jokes mild but recognizable.
- Glossary: Gordon Ramsay = 戈登·拉姆齐; Hell's Kitchen = 地狱厨房; Battle of the Ages = 年龄之战; Chef Christina = 克里斯蒂娜主厨; Chef Jason = 杰森主厨; Red kitchen / Red Team = 红厨房 / 红队; Blue kitchen / Blue Team = 蓝厨房 / 蓝队; 20-somethings = 二十多岁的人; 40-somethings = 四十多岁的人; Vlad = 弗拉德; Truffle Boy = 松露男孩; Alex = 亚历克斯; Ileana = 伊莱亚娜; Sakari = 萨卡里; Nicole = 妮可; Dafne = 达芙妮; Charlene = 夏琳; Tara = 塔拉; Cheyenne = 夏延; O'Shay = 奥谢; Abe = 艾布; Alejandro = 亚历杭德罗; Mindy = 明迪; Alyssa = 艾丽莎; Billy = 比利; B True = B True（比利的绰号）; Summer = 萨默; Brett = 布雷特; Zeus = 宙斯; Michael Cimarusti = 迈克尔·奇马鲁斯蒂; Gene Simmons = 吉恩·西蒙斯; Tony Hawk = 托尼·霍克; Hell's Kitchen Caesars Atlantic City = 地狱厨房凯撒大西洋城餐厅; Los Angeles = 洛杉矶; Chicago = 芝加哥; Wyoming = 怀俄明州; Playboy Mansion = 花花公子豪宅; signature dish challenge = 招牌菜挑战赛; punishment pass = 惩罚免除券; sous chef = 副厨师长; executive chef = 行政总厨; head chef = 主厨; line = 炉台; Carolina Gold rice = 卡罗来纳金米; risotto = 意大利烩饭

### Elsbeth S01E01 (opensubtitles:7641142)

**9.** You got this, Todd?
- Haiku 5.5: 这边你能搞定吧，托德？
- Haiku 5.5, thinking off: 这边你能应付吧，托德？
- Haiku 5.5 + show notes: 托德，你能搞定吗？
- Sonnet 5.5: 这儿交给你了，托德？
- Opus 5.5: 托德，你搞得定吧？

**33.** So hath it fallen here.
- Haiku 5.5: 事情便这样发生了。
- Haiku 5.5, thinking off: 事情就这样发生了。
- Haiku 5.5 + show notes: 事已至此。
- Sonnet 5.5: 事情就这样落幕了。
- Opus 5.5: 此事便如此结束。

**62.** ♪ And getting lit like the tip ♪
- Haiku 5.5: ♪ 闪耀得像 ♪
- Haiku 5.5, thinking off: ♪ 像尖顶一样闪闪发光 ♪
- Haiku 5.5 + show notes: ♪ 闪耀如同 ♪
- Sonnet 5.5: ♪ 像洛克菲勒的塔尖一样闪亮 ♪
- Opus 5.5: ♪ 闪耀得就像那尖顶 ♪

**83.** ♪ Getting lit like the tip of
- Haiku 5.5: ♪ 闪耀得像那尖顶 ♪
- Haiku 5.5, thinking off: ♪ 像尖顶一样闪闪发光
- Haiku 5.5 + show notes: ♪ 闪耀如同
- Sonnet 5.5: ♪ 像塔尖一样闪亮 ♪
- Opus 5.5: ♪ 闪耀得就像

**91.** Um, I'm supposed to meet with... Ooh!
- Haiku 5.5: 嗯，我本来是要跟……哦！
- Haiku 5.5, thinking off: 嗯，我应该是来见……哦！
- Haiku 5.5 + show notes: 呃，我是来见……哦！
- Sonnet 5.5: 呃，我约好要见……哦！
- Opus 5.5: 我约了……哇！

**229.** Oh, Elsbeth Tascioni.
- Haiku 5.5: 哦，我是Elsbeth Tascioni。
- Haiku 5.5, thinking off: 哦，我是Elsbeth Tascioni。
- Haiku 5.5 + show notes: 哦，埃尔斯贝斯·塔西奥尼。
- Sonnet 5.5: 哦,艾尔斯贝丝·塔西奥尼。
- Opus 5.5: 哦，艾尔斯贝丝·塔肖尼。

**317.** So, you screwed me?
- Haiku 5.5: 所以，你把我害惨了？
- Haiku 5.5, thinking off: 所以，你耍了我？
- Haiku 5.5 + show notes: 所以，你坑了我？
- Sonnet 5.5: 你这是坑我？
- Opus 5.5: 你坑我？

**380.** I play it all the time.
- Haiku 5.5: 我总是在放。
- Haiku 5.5, thinking off: 我一直在听。
- Haiku 5.5 + show notes: 我总是放来听。
- Sonnet 5.5: 我一直在听。
- Opus 5.5: 我天天放。

**422.** Uh... Oh, I'm so sorry.
- Haiku 5.5: 呃……哦，真不好意思。
- Haiku 5.5, thinking off: 呃……哦，真对不起。
- Haiku 5.5 + show notes: 呃……哦，实在抱歉。
- Sonnet 5.5: 呃……哦，真抱歉。
- Opus 5.5: 呃……真对不起。

**436.** - Does it matter? - Yes.
- Haiku 5.5: - 有关系吗？ - 有。
- Haiku 5.5, thinking off: ——重要吗？——是的。
- Haiku 5.5 + show notes: ——这重要吗？——是的。
- Sonnet 5.5: -我介意有用吗？ -有用。
- Opus 5.5: -我介意有用吗？-有用。

**474.** It's really quite something.
- Haiku 5.5: 真的很棒。
- Haiku 5.5, thinking off: 真的非常棒。
- Haiku 5.5 + show notes: 确实非同凡响。
- Sonnet 5.5: 确实相当了不起。
- Opus 5.5: 确实很精彩。

**554.** at the cast party at the exact time
- Haiku 5.5: 在演员聚会上，时间恰好是
- Haiku 5.5, thinking off: 在剧组聚会上，正是奥利维亚发短信的
- Haiku 5.5 + show notes: 在庆功派对上，
- Sonnet 5.5: 在剧组派对上，
- Opus 5.5: 在演员派对上，恰好就在

**574.** after each line...
- Haiku 5.5: 每行之后留两个空格……
- Haiku 5.5, thinking off: 空两格……
- Haiku 5.5 + show notes: 是不是也留两个空格……
- Sonnet 5.5: 在每句之后……
- Opus 5.5: 每行后面都空两格……

**597.** about that acting class that I saw?
- Haiku 5.5: 我看到的那堂表演课上，
- Haiku 5.5, thinking off: 是亚历克斯说，
- Haiku 5.5 + show notes: 是亚历克斯说，
- Sonnet 5.5: 关于我看的那堂表演课。
- Opus 5.5: 是什么吗？

**699.** you've been a busy little bee.
- Haiku 5.5: 你最近可真忙啊。
- Haiku 5.5, thinking off: 你最近可真是忙个不停啊。
- Haiku 5.5 + show notes: 你最近真是忙得团团转。
- Sonnet 5.5: 你一直是只忙碌的小蜜蜂。
- Opus 5.5: 你像只小蜜蜂一样忙个不停。

Show notes written for the "+ show notes" option:

- Summary: Elsbeth Tascioni, a former Chicago defense lawyer now serving as outside observer for the NYPD Major Case Unit under a consent decree, investigates the death of actress Olivia Cherry, initially ruled a suicide, in New York. Detective Smullen and Captain Wagner run the case, while Cary Agos is her Chicago colleague and DOJ agent Celetano is her boss. The main suspect is acting professor Alex Modarian, with his TA Todd Ritter and student actress Lana also involved; the episode is full of theatre talk, quoting Shakespeare's Macbeth and Euripides' Medea, and song lyrics from musicals.
- Register: Mostly casual, witty American English among colleagues and students with slang and banter, with formal police and courtroom address (Captain, Detective, sir, Ms. Tascioni) and theatre jargon; Shakespeare and Greek tragedy passages should be rendered in elevated, archaic-style Chinese.
- Glossary: Elsbeth Tascioni = 埃尔斯贝斯·塔西奥尼; Olivia Cherry = 奥利维亚·切里; Alex Modarian = 亚历克斯·莫达里安; Todd Ritter = 托德·里特; Lana = 拉娜; Smullen = 斯穆伦; Captain Wagner = 瓦格纳队长; Cary Agos = 卡里·阿戈斯; Celetano = 塞莱塔诺; Officer Blanke = 布兰克警官; Officer Kaya = 卡亚警官; Ailune = 艾露恩; Beatrice Bruni = 贝阿特丽丝·布鲁尼; Trevor James = 特雷弗·詹姆斯; Donalbain = 唐纳本; Lady Macbeth = 麦克白夫人; Mr. Modarian = 莫达里安教授; Ms. Tascioni = 塔西奥尼女士; Major Case Unit = 重大案件组; consent decree = 同意令; DOJ = 司法部; Lindsay Yards = 林赛庄园; Pub 18 = 18号酒吧; Peking Dynasty = 北京王朝; Baird = 贝尔德街; Chinatown = 唐人街; High Line = 高线公园; Statue of Liberty = 自由女神像; Rockefeller = 洛克菲勒中心; Times Square = 时代广场; Brooklyn = 布鲁克林; Chicago = 芝加哥; Old Irish = Old Irish 体香剂; Ralph Lauren = 拉夫劳伦; Cats = 《猫》; The Lion King = 《狮子王》; Wicked = 《魔法坏女巫》; Macbeth = 《麦克白》; Medea = 《美狄亚》; Ino = 伊诺; Argo = 阿尔戈号; Flying Nun = 《飞天修女》; SIM card cloning tool = SIM卡克隆工具; lorazepam = 劳拉西泮

### 18 Again S01E03 (opensubtitles:6746358)

**43.** Jung Da Jung!
- Haiku 5.5: 郑多静！
- Haiku 5.5, thinking off: 郑多正！
- Haiku 5.5 + show notes: 郑多晶！
- Sonnet 5.5: 丁多情！

**56.** Da Jung, wait.
- Haiku 5.5: 多静，等等。
- Haiku 5.5, thinking off: 多正，等等。
- Haiku 5.5 + show notes: 多晶，等一下。
- Sonnet 5.5: 多情，等等。

**88.** What, Jung Da Jung?
- Haiku 5.5: 什么，郑多静？
- Haiku 5.5, thinking off: 什么，郑多正？
- Haiku 5.5 + show notes: 怎么了，郑多晶？
- Sonnet 5.5: 干嘛，丁多情？

**104.** Seriously, Da Jung?
- Haiku 5.5: 认真的吗，多静？
- Haiku 5.5, thinking off: 说真的，多正？
- Haiku 5.5 + show notes: 多晶，你认真的？
- Sonnet 5.5: 不是吧，多情？

**112.** Don't be ridiculous.
- Haiku 5.5: 别荒唐了。
- Haiku 5.5, thinking off: 别荒唐了。
- Haiku 5.5 + show notes: 别说废话了。
- Sonnet 5.5: 别胡说了。

**147.** - Dream? - Dream?
- Haiku 5.5: - 梦？ - 梦？
- Haiku 5.5, thinking off: 梦？
- Haiku 5.5 + show notes: - 梦？ - 梦？
- Sonnet 5.5: - 做梦?- 做梦?

**203.** Cut it out.
- Haiku 5.5: 别说了。
- Haiku 5.5, thinking off: 闭嘴。
- Haiku 5.5 + show notes: 够了。
- Sonnet 5.5: 够了。

**369.** You're very mature, Woo Young.
- Haiku 5.5: 宇英，你很懂事。
- Haiku 5.5, thinking off: 你真成熟，宇永。
- Haiku 5.5 + show notes: 宇荣，你很成熟。
- Sonnet 5.5: 你真成熟，宇英。

**392.** Kwon Yoo Mi.
- Haiku 5.5: 权柚美。
- Haiku 5.5, thinking off: 权柚美。
- Haiku 5.5 + show notes: 权有美。
- Sonnet 5.5: 权裕美。

**517.** I'm from "Exploration Planning Issue Room".
- Haiku 5.5: 我来自“探索策划议题室”。
- Haiku 5.5, thinking off: 我来自“策划议题室”。
- Haiku 5.5 + show notes: 我是“探访策划组”的。
- Sonnet 5.5: 我是《探索企划特辑室》的。

**652.** - Go! - Go!
- Haiku 5.5: 走！ 走！
- Haiku 5.5, thinking off: ——上！——上！
- Haiku 5.5 + show notes: - 上！ - 上！
- Sonnet 5.5: -加油!-加油!

**724.** - Woo Young. - Yes?
- Haiku 5.5: - 宇英。 - 嗯？
- Haiku 5.5, thinking off: 宇英。怎么了？
- Haiku 5.5 + show notes: - 宇荣。- 嗯？
- Sonnet 5.5: - 友英。- 嗯？

**775.** Hey, Woo Young.
- Haiku 5.5: 宇英，嘿。
- Haiku 5.5, thinking off: 嘿，宇英。
- Haiku 5.5 + show notes: 宇荣啊。
- Sonnet 5.5: 嘿，友英。

**800.** Yes, Da Jung.
- Haiku 5.5: 是的，多政。
- Haiku 5.5, thinking off: 对，多贞。
- Haiku 5.5 + show notes: 对，多晶。
- Sonnet 5.5: 是的，多晶。

**873.** - Yes, Da Jung? - Hong Dae Young.
- Haiku 5.5: - 怎么了，Da Jung？- 是Hong Dae Young。
- Haiku 5.5, thinking off: 怎么了，大正？
- Haiku 5.5 + show notes: - 怎么了，郑多晶？ - 洪大英。
- Sonnet 5.5: - 什么事,多정?- 洪大荣。

Show notes written for the "+ show notes" option:

- Summary: This Korean-set drama follows Jung Da Jung, a woman who had a son with Hong Dae Young as a teenager and now returns to work as a JBC news anchor, while the parents of the two teens (Hong Si Ah and Hong Si Woo, plus Ko Woo Young) clash at school over allowances and respect. Da Jung's former classmates Ko Deok Jin and Hong Dae Young, now grown men, suspect each other of fatherhood and rivalry, and Ye Ji Hoon, a Seum baseball pitcher, appears as a celebrity interviewee. The tone shifts between school-life comedy, workplace rivalry at JBC, and romantic tension.
- Register: Casual conversational Korean rendered in mostly informal, colloquial English with slang and teasing among teens, polite speech toward elders and bosses (Ms. Jung, Mr. Heo, Director), and blunt insults between grown friends; use formal, respectful Chinese for workplace and older characters and casual spoken Chinese for teens.
- Glossary: Jung Da Jung = 郑多晶; Hong Dae Young = 洪大英; Ko Deok Jin = 高德镇; Ko Woo Young = 高宇荣; Hong Si Ah = 洪施雅; Hong Si Woo = 洪施宇; Ye Ji Hoon = 叶智勋; Kwon Yoo Mi = 权有美; Lim Ja Young = 林子英; Nam Gi Tae = 南基泰; Heo Woong Ki = 许雄基; Koo Ja Sung = 具子成; Park Jeong Hyeon = 朴贞贤; Ha Gyeong Hwa = 河京华; Ae Rin = 爱麟; Min Ji = 珉智; Seo Hyun = 瑞贤; JBC = JBC电视台; Seum = Seum队; GLW (genetic lottery winner) = 基因彩票赢家; Water Slap = 泼水事件; Thursday Man = 周四先发投手; Exploration Planning Issue Room = 探访策划组; Live 25 = Live 25节目组; The Tortoise and the Hare = 《龟兔赛跑》; old fossil = 老古董; tteokbokki = 炒年糕; kimchi = 泡菜; MLB = 美国职棒大联盟; severance pay = 离职金
