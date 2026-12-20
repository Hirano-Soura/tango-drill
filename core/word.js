// 語そのものに関する純粋関数。ブラウザの API に触れない(INV-6)。
// 出自: toeic-drill の 単語ドリル.html(normPos / keyOf / posParts / jaSenses / sensesOverlap)。

/**
 * 1 語のデータ。項目名は toeic-drill の単語データを引き継ぎ、tags と exSrc を足した。
 * 各項目の規則は Docs/20_ImportFormat.md §2。
 * @typedef {object} Word
 * @property {string} en 見出し語
 * @property {string} [pos] 品詞("名" "動" "形" … 複数は "動/名"、句は "動詞句" 等)
 * @property {string} [trans] 動詞の自他("vt" / "vi" / "vt/vi")
 * @property {string} [ja] 日本語の意味
 * @property {string} [ex] 英語の例文
 * @property {string} [exJa] 例文の和訳
 * @property {string} [note] 補足
 * @property {string} [kind] 句表現なら "phrase"
 * @property {string[]} [tags] 利用者が付ける束ね("第3週" など)
 * @property {'self' | 'ai' | 'set'} [exSrc] 例文の出どころ(自作 / AI 生成 / 教材セット)
 */

/** 動詞の自他の値(Docs/20_ImportFormat.md §2) */
export const TRANS_VALUES = /** @type {const} */ (['vt', 'vi', 'vt/vi']);

/**
 * 自他の短い印と説明。印は既存アプリ(toeic-drill)の品詞欄のバッジと同じ。
 * @type {Readonly<Record<string, { mark: string, title: string }>>}
 */
export const TRANS_LABEL = Object.freeze({
  vt: { mark: '他', title: '他動詞(目的語を直接とる)' },
  vi: { mark: '自', title: '自動詞(目的語を直接とらない。前置詞が要る)' },
  'vt/vi': { mark: '他自', title: '他動詞・自動詞の両用' },
});

/**
 * 品詞の略号と、略さない名前。取り込みの別名の正規化(importFormat.js の normalizePos)と、
 * 単語帳の品詞での絞り込み(search.js)がこの表を引く。
 * @type {Readonly<Record<string, string>>}
 */
export const POS_NAMES = Object.freeze({
  名: '名詞', 動: '動詞', 形: '形容詞', 副: '副詞', 前: '前置詞', 接: '接続詞', 代: '代名詞', 間: '間投詞',
});

/**
 * POS_NAMES の逆引き(略さない名前 → 略号。「前置詞」→「前」)。
 * @type {Readonly<Record<string, string>>}
 */
export const POS_CODE_OF_NAME = Object.freeze(Object.fromEntries(Object.entries(POS_NAMES).map(([code, name]) => [name, code])));

/**
 * 品詞の色の鍵(T-5.11。新LP版から移した)。画面は鍵を CSS 変数 `--pos-<鍵>` と印の class `k-<鍵>` に引くだけで、品詞の文字を見て分岐しない。
 * 色の値は index.html の CSS 変数だけが持つ(tests/core/posColor.test.js が、全ての鍵に明暗の両方の値があることを見る)。
 * @type {Readonly<Record<string, string>>}
 */
export const POS_COLOR_KEYS = Object.freeze({
  名: 'n', 動: 'v', 形: 'adj', 副: 'adv', 前: 'prep', 接: 'conj', 代: 'pron', 間: 'intj',
});

/** 品詞が無い・判らない語の色の鍵(無彩色) */
export const POS_COLOR_NONE = 'none';

/**
 * 品詞の 1 つの部分(posParts の 1 要素)の色の鍵。略号(「副」)はそのまま、句(「副詞句」「前置詞句」)は元の品詞の略さない名前で始まるかで引く。
 * @param {string} part
 * @returns {string}
 */
function posColorKey(part) {
  if (POS_COLOR_KEYS[part]) return POS_COLOR_KEYS[part];
  const code = Object.keys(POS_NAMES).find((c) => part.startsWith(POS_NAMES[c]));
  return code ? POS_COLOR_KEYS[code] : POS_COLOR_NONE;
}

/**
 * 品詞の印に並べる部分と、その色の鍵。"形/副" → [{形, adj}, {副, adv}]、"副詞句" → [{副詞句, adv}]。
 * 品詞が空の語は label が空の 1 つ(画面は「品詞なし」と出す)。
 * @param {Pick<Word, 'pos' | 'kind'>} w
 * @returns {{ label: string, key: string }[]}
 */
export function posColorParts(w) {
  if (!normPos(w)) return [{ label: '', key: POS_COLOR_NONE }];
  return posParts(w).map((label) => ({ label, key: posColorKey(label) }));
}

/**
 * 語の色の鍵(重なりを除き、品詞の並びの順)。帯はこの数で等分する。
 * @param {Pick<Word, 'pos' | 'kind'>} w
 * @returns {string[]}
 */
export function posColorKeys(w) {
  return [...new Set(posColorParts(w).map((p) => p.key))];
}

/**
 * 語の種別の呼び名。単語帳の印・件数の表示と、絞り込み(search.js)で「単語」「句表現」と打ったときに引く。
 * @type {Readonly<{ word: string, phrase: string }>}
 */
export const KIND_NAMES = Object.freeze({ word: '単語', phrase: '句表現' });

/** 括弧書きの補足(全角・半角)を落とす */
const PAREN = /[（(][^）)]*[）)]/g;

/** 訳語の中の語義の区切り(jaSenses と、取り込みで意味を足すときに使う) */
export const JA_SEP = /[、;；,，／]|\s\/\s/;

/**
 * 品詞から括弧書きの補足を落として正規化する。
 * @param {Pick<Word, 'pos'>} w
 * @returns {string}
 */
export function normPos(w) {
  return String(w.pos || '').replace(PAREN, '').trim();
}

/**
 * 語の同一性の鍵(INV-4)。同じ綴りで品詞の違う語(secure 形/動)を別の語として扱う。
 * 表示・履歴・重複除去のすべてをこの鍵で揃える。
 * @param {Pick<Word, 'en' | 'pos'>} w
 * @returns {string}
 */
export function keyOf(w) {
  return w.en + '|' + normPos(w);
}

/**
 * 句表現か。kind が "phrase" か、品詞に「句」を含む語。
 * 取り込みは品詞に「句」を含む語に kind を付けるが、付いていない入力でも同じに扱う。
 * @param {Pick<Word, 'pos' | 'kind'>} w
 * @returns {boolean}
 */
export function isPhrase(w) {
  return w.kind === 'phrase' || normPos(w).includes('句');
}

/**
 * 品詞を配列に分解する。"動/名" → ["動", "名"]。空なら句表現は "句"、それ以外は ""。
 * @param {Pick<Word, 'pos' | 'kind'>} w
 * @returns {string[]}
 */
export function posParts(w) {
  const raw = String(w.pos || '').replace(PAREN, '');
  const parts = raw.split(/[\/・,、|]/).map((x) => x.trim()).filter(Boolean);
  return parts.length ? parts : [w.kind === 'phrase' ? '句' : ''];
}

/**
 * 自他を持つ語か。品詞を分けた中に「動」があるもの(名/動 を含む)。
 * 「動詞句」などの句は含めない(既存アプリの単語データも句には自他を付けていない)。
 * @param {Pick<Word, 'pos' | 'kind'>} w
 * @returns {boolean}
 */
export function isVerb(w) {
  return posParts(w).includes('動');
}

/**
 * 自他がまだ無い動詞か(既存の語に自他を補う対象。Docs/20_ImportFormat.md §6)。
 * @param {Pick<Word, 'pos' | 'kind' | 'trans'>} w
 * @returns {boolean}
 */
export function needsTrans(w) {
  return isVerb(w) && !w.trans;
}

/**
 * 訳語を「語義の集合」に分解する。
 * 誤答候補を選ぶ前に、語義が重なる語を外すために使う。助詞まで落として意図的に過剰に寄せる
 * (紛らわしい語を誤答に出してしまう方が害が大きい)。
 * @param {string | undefined} ja
 * @returns {Set<string>}
 */
export function jaSenses(ja) {
  const body = String(ja || '').replace(PAREN, '');
  const out = new Set();
  for (const p of body.split(JA_SEP)) {
    const t = p
      .replace(/[〜～]/g, '')
      .replace(/\bA\b|\bB\b/g, '')
      .replace(/[をにがはへとのも\s]/g, '')
      .trim();
    if (t) out.add(t);
  }
  return out;
}

/**
 * 2 つの訳語の語義が 1 つでも重なるか。
 * @param {string | undefined} jaA
 * @param {string | undefined} jaB
 * @returns {boolean}
 */
export function sensesOverlap(jaA, jaB) {
  const b = jaSenses(jaB);
  for (const s of jaSenses(jaA)) {
    if (b.has(s)) return true;
  }
  return false;
}
