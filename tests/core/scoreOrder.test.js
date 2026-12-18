// スコア出題(Docs/21_Quiz.md §8)。式の導出は作者の非公開のノート(Knowledge の Code/単語帳スコア出題/設計.md)。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyOf } from '../../core/word.js';
import { recordAnswer, answerLog, emptyRecords } from '../../core/review.js';
import { moveKeys } from '../../core/book.js';
import {
  SCORE_SCHEMES, SCORE_COMMON, DEFAULT_SCHEME, isScoreScheme, stabilityOf, priority, scoreOf, pickNext, prevDayCount,
  scoreSummary, loggedP, outcomeOf, lastAnsweredKey,
} from '../../core/scoreOrder.js';

/** @typedef {import('../../core/book.js').Book} Book */
/** @typedef {import('../../core/word.js').Word} Word */
/** @typedef {import('../../core/review.js').LogEntry} LogEntry */

const H = 3600 * 1000;
const G = SCORE_SCHEMES['G-v2'];
const E = SCORE_SCHEMES['E-v1'];
const C = SCORE_SCHEMES['C-v1'];
/** 2026-12-17 12:00(UTC) */
const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();
/** 枠を使わない乱数(今週枠・新語の枠の判定をすべて外す) */
const noFrame = () => 0.99;

/** @param {string} en @returns {Word} */
const w = (en) => ({ en, pos: '名', ja: en + 'の意味' });

/**
 * 語と追加日だけの単語帳。
 * @param {[string, string][]} list [見出し語, 追加日]
 * @returns {Book}
 */
const bookOf = (list) => ({
  words: list.map(([en]) => w(en)),
  added: Object.fromEntries(list.map(([en, d]) => [en + '|名', d])),
  records: emptyRecords(),
  starred: [],
});

/**
 * 語に回答を積む。
 * @param {Book} b
 * @param {string} en
 * @param {'ok' | 'mis' | 'no'} o
 * @param {number} at
 * @returns {Book}
 */
const answer = (b, en, o, at) => ({
  ...b,
  records: recordAnswer(b.records, en + '|名', o === 'ok', o !== 'no', iso(at), { scheme: 'G-v2', P: null }),
});

/** @param {'ok' | 'mis' | 'no'} o @param {number | null} at @returns {LogEntry} */
const entry = (o, at) => ({ t: at === null ? null : iso(at), self: o === 'no' ? 0 : 1, hist: o === 'ok' ? 1 : 0, scheme: 'G-v2', P: null });

// --- 設定 ---------------------------------------------------------------------------------

test('設定: 既定は案G(G-v2)で、§6 の値を持つ。案E は c = 1、案C は c が十分大きく今週枠を使わない', () => {
  assert.equal(DEFAULT_SCHEME, 'G-v2');
  assert.deepEqual({ ...G, desc: undefined }, { label: 'おすすめ', desc: undefined, c: 13, rStar: 0.74, m: 0.43, w: 0.58, a: 120 });
  assert.deepEqual({ ...E, desc: undefined }, { label: '定着重視', desc: undefined, c: 1, rStar: 0.85, m: 1, w: 0.25, a: 4 });
  assert.equal(C.c >= 1e12, true);
  assert.equal(C.w, 0);
  // 画面の名前と説明に、開発側の呼び名(案G など)と版の名前を出さない(Docs/21_Quiz.md §8)
  for (const [id, sc] of Object.entries(SCORE_SCHEMES)) {
    assert.ok(sc.label && sc.desc, `${id} に画面の名前と説明がある`);
    assert.doesNotMatch(sc.label + sc.desc, /案|G-v|E-v|C-v/, `${id} の画面の文言`);
  }
  assert.equal(new Set(Object.values(SCORE_SCHEMES).map((sc) => sc.label)).size, Object.keys(SCORE_SCHEMES).length, '名前が重ならない');
  assert.deepEqual({ ...SCORE_COMMON }, { S0: 2, NEW_RATE: 0.2, WEEK_DAYS: 6, PREV_DEFAULT: 30 });
  assert.equal(isScoreScheme('G-v2'), true);
  assert.equal(isScoreScheme('mix'), false);
  assert.equal(isScoreScheme('toString'), false);
});

// --- 推定の安定度 -----------------------------------------------------------------------------

test('Ŝ の更新: 初回の確信正答は a S0、確信正答は max(2.5Ŝ, 1.5Δt)、不知は S0、思い違いは 0.5 S0(§3.2)', () => {
  assert.equal(stabilityOf([], 120), null);
  assert.equal(stabilityOf([entry('ok', 0)], 120), 240);
  assert.equal(stabilityOf([entry('ok', 0)], 4), 8);
  assert.equal(stabilityOf([entry('no', 0)], 120), 2);
  assert.equal(stabilityOf([entry('mis', 0)], 120), 1);
  // 不知のあと 8 時間後に確信正答: max(2.5 × 2, 1.5 × 8) = 12
  assert.equal(stabilityOf([entry('no', 0), entry('ok', 8 * H)], 120), 12);
  // 不知のあと 1 時間後に確信正答: max(5, 1.5) = 5
  assert.equal(stabilityOf([entry('no', 0), entry('ok', 1 * H)], 120), 5);
  // 確信正答のあとの不知・思い違いは振り出しに戻す
  assert.equal(stabilityOf([entry('ok', 0), entry('ok', 48 * H), entry('mis', 50 * H)], 120), 1);
  // 2 回目以降の確信正答に a は使わない(初回だけ)
  assert.equal(stabilityOf([entry('no', 0), entry('ok', 1 * H)], 4), 5);
});

test('Ŝ の初期化: 時刻の分からない確信正答は 1.5Δt の項を省き、2.5Ŝ にする(§3.5)', () => {
  assert.equal(stabilityOf([entry('no', null), entry('ok', null)], 120), 5);
  assert.equal(stabilityOf([entry('ok', null), entry('ok', null)], 120), 600);
  // 自己申告の無い古い誤答は不知とみなす
  assert.equal(outcomeOf({ t: null, self: null, hist: 0, scheme: 'legacy', P: null }), 'no');
  assert.equal(outcomeOf({ t: null, self: null, hist: 1, scheme: 'legacy', P: null }), 'ok');
});

test('ログの無い既存の語から、hist・self を古い順に再生して Ŝ を作れる。最後に答えた時刻は last(§3.5)', () => {
  /** @type {Book} */
  const b = {
    ...bookOf([['old', '2026-09-01']]),
    records: { hist: { 'old|名': [0, 1, 1] }, self: { 'old|名': [0, 1, 1] }, last: { 'old|名': iso(NOW - 10 * H) } },
  };
  const log = answerLog(b.records, 'old|名');
  assert.deepEqual(log.map((e) => [e.t, e.self, e.hist, e.scheme]), [
    [null, 0, 0, 'legacy'], [null, 1, 1, 'legacy'], [iso(NOW - 10 * H), 1, 1, 'legacy'],
  ]);
  const s = scoreOf(b, b.words[0], G, NOW);
  assert.equal(s.seen, true);
  assert.equal(s.S, 2 * 2.5 * 2.5); // 不知 → 2.5 倍 → 2.5 倍
  assert.ok(Math.abs(/** @type {number} */ (s.dt) - 10) < 1e-9);
  assert.ok(Math.abs(/** @type {number} */ (s.R) - Math.exp(-10 / 12.5)) < 1e-12);
  // 陽性対照: 記録の無い語は未出題
  assert.equal(scoreOf(bookOf([['x', '2026-09-01']]), w('x'), G, NOW).seen, false);
});

test('last の無い古い記録(v1)は、追加日の 0 時に答えたものとみなす', () => {
  /** @type {Book} */
  const b = { ...bookOf([['v1', '2026-12-16']]), records: { hist: { 'v1|名': [1] }, self: { 'v1|名': [1] } } };
  const s = scoreOf(b, b.words[0], G, Date.parse('2026-12-16T00:00:00') + 5 * H);
  assert.ok(Math.abs(/** @type {number} */ (s.dt) - 5) < 1e-9);
});

// --- 回答ログ -------------------------------------------------------------------------------

test('回答ログ: ログの無い語に初めて答えると、hist・self から作った回答を先頭に写してから今回の回答を足す', () => {
  /** @type {Book} */
  let b = {
    ...bookOf([['old', '2026-09-01']]),
    records: { hist: { 'old|名': [1, 0] }, self: { 'old|名': [0] }, last: { 'old|名': '2026-12-01T00:00:00.000Z' } },
  };
  b = { ...b, records: recordAnswer(b.records, 'old|名', true, true, iso(NOW), { scheme: 'G-v2', P: 2.5 }) };
  assert.deepEqual(b.records.log?.['old|名'], [
    { t: null, self: null, hist: 1, scheme: 'legacy', P: null },
    { t: '2026-12-01T00:00:00.000Z', self: 0, hist: 0, scheme: 'legacy', P: null },
    { t: iso(NOW), self: 1, hist: 1, scheme: 'G-v2', P: 2.5 },
  ]);
  // 2 回目からは写さずに足すだけ。hist は直近 KEEP 件で切れても、ログは切らない
  for (let i = 1; i <= 12; i++) b = { ...b, records: recordAnswer(b.records, 'old|名', false, false, iso(NOW + i * H), { scheme: 'mix', P: null }) };
  assert.equal(b.records.log?.['old|名'].length, 15);
  assert.equal(b.records.hist['old|名'].length, 10);
  assert.equal(b.records.last?.['old|名'], iso(NOW + 12 * H));
});

test('回答ログ: 日時を渡さない記録(既存アプリとの比較)はログに足さない', () => {
  const r = recordAnswer(emptyRecords(), 'a|名', true, true);
  assert.deepEqual(r.log, {});
  assert.deepEqual(r.hist, { 'a|名': [1] });
});

test('回答ログ: 鍵を付け替えると、正誤・自己申告・最後の回答日時と 1 組で移る', () => {
  let b = bookOf([['x', '2026-12-01']]);
  b = answer(b, 'x', 'ok', NOW);
  const out = moveKeys(b, [{ from: 'x|名', to: 'x|動' }]);
  assert.equal(out.records.log?.['x|動']?.length, 1);
  assert.equal(out.records.log?.['x|名'], undefined);
});

test('loggedP: 優先度の順なら 4 桁に丸めた P、枠から出したら枠の名前', () => {
  const item = /** @type {any} */ ({ P: 2.718281828 });
  assert.equal(loggedP({ item, via: 'score' }), 2.7183);
  assert.equal(loggedP({ item, via: 'new' }), 'new');
  assert.equal(loggedP({ item, via: 'week' }), 'week');
});

// --- 優先度の式 -------------------------------------------------------------------------------

/** 期限比の並びを、案G の P の大きい順に並べ替える */
const orderBy = (/** @type {number[]} */ xs, /** @type {(x: number) => number} */ f) =>
  xs.map((x, i) => [f(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((p) => p[1]);

const XS = Array.from({ length: 200 }, (_, i) => Math.exp(((i * 7919) % 200) / 200 * 12 - 4)); // e^-4 〜 e^8 を散らす

test('c = 1 のときの順番は案E(期限の来た語の中で x の小さい順、期限前は x の大きい順)と同じ', () => {
  const pe = (/** @type {number} */ x) => (x >= 1 ? 2 + 1 / x : x);
  assert.deepEqual(orderBy(XS, (x) => priority(x, 1)), orderBy(XS, pe));
  // 陽性対照: c = 13 では案E と順番が変わる
  assert.notDeepEqual(orderBy(XS, (x) => priority(x, 13)), orderBy(XS, pe));
});

test('c が十分大きいときの順番は案C(x の大きい順)と同じ', () => {
  assert.deepEqual(orderBy(XS, (x) => priority(x, C.c)), orderBy(XS, (x) => x));
  // 陽性対照: c = 13 では案C と順番が変わる
  assert.notDeepEqual(orderBy(XS, (x) => priority(x, 13)), orderBy(XS, (x) => x));
});

test('案G: 期限の来た語は期限前の語より先。期限の来た語の中では x が c に(対数で)近い語が先', () => {
  assert.ok(priority(1, 13) > priority(0.99, 13));
  assert.ok(priority(13, 13) > priority(6, 13) && priority(13, 13) > priority(30, 13));
  assert.equal(priority(13, 13), 3);
  assert.ok(Math.abs(priority(13 * 2, 13) - priority(13 / 2, 13)) < 1e-12);
});

// --- 出題 -----------------------------------------------------------------------------------

test('思い違いの語は不知の語より早く戻る(同じ時刻に答えたとき)', () => {
  let b = bookOf([['mis', '2026-12-10'], ['no', '2026-12-10']]);
  b = answer(answer(b, 'mis', 'mis', NOW), 'no', 'no', NOW);
  // 最優先になる時期 c I = c Ŝ ln(1/R*) は、思い違いで約 3.9 時間、不知で約 7.8 時間
  const top = (/** @type {string} */ en) => {
    const s = scoreOf(b, w(en), G, NOW);
    return /** @type {number} */ (s.S) * Math.log(1 / G.rStar) * G.c;
  };
  assert.ok(Math.abs(top('mis') - 3.91) < 0.01 && Math.abs(top('no') - 7.83) < 0.01);
  // 思い違いの語が最優先になる約 3.9 時間後までは、思い違いの語が先(それを過ぎると、最優先の時期に近い不知の語が先になる)
  for (const hours of [1, 2, 3.5]) {
    const p = pickNext(b, { scheme: G, now: NOW + hours * H, rng: noFrame });
    assert.equal(p?.item.key, 'mis|名', `${hours} 時間後`);
  }
});

test('答えた直後の語は先頭に来ない(直前に答えた語を除かなくても、x ≈ 0 で後ろに回る)', () => {
  let b = bookOf([['a', '2026-12-01'], ['b', '2026-12-01'], ['c', '2026-12-01']]);
  b = answer(answer(answer(b, 'a', 'no', NOW - 30 * H), 'b', 'no', NOW - 20 * H), 'c', 'no', NOW - 10 * H);
  for (const scheme of [G, E, C]) {
    let book = b;
    let now = NOW;
    /** @type {string[]} */
    const seq = [];
    for (let i = 0; i < 6; i++) {
      const p = pickNext(book, { scheme, now, rng: noFrame });
      assert.ok(p);
      if (seq.length) assert.notEqual(p.item.key, seq[seq.length - 1], `${scheme.label}: ${seq.join(' → ')} の次`);
      seq.push(p.item.key);
      book = answer(book, p.item.word.en, 'ok', now);
      now += 60 * 1000;
    }
  }
});

test('直前に答えた語と、この回にカードで見せた語は、ほかに出せる語があるかぎり出さない', () => {
  let b = bookOf([['a', '2026-12-01'], ['b', '2026-12-01']]);
  b = answer(answer(b, 'a', 'no', NOW - 30 * H), 'b', 'no', NOW - 1 * H);
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: noFrame })?.item.key, 'a|名');
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: noFrame, exclude: new Set(['a|名']), lastKey: 'b|名' })?.item.key, 'b|名');
  // すべて除いたときは、直前に答えた語以外から出す。1 語しか無ければその語を出す
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: noFrame, exclude: new Set(['a|名', 'b|名']), lastKey: 'a|名' })?.item.key, 'b|名');
  const one = bookOf([['solo', '2026-12-01']]);
  assert.equal(pickNext(one, { scheme: G, now: NOW, rng: noFrame, exclude: new Set(['solo|名']), lastKey: 'solo|名' })?.item.key, 'solo|名');
  assert.equal(pickNext(bookOf([]), { scheme: G, now: NOW }), null);
});

test('再開: 開き直して始めても、最後に答えた語は先頭に出さない(lastAnsweredKey を lastKey と exclude に渡す)', () => {
  // 今週の語が出題済みだけのとき、今週枠は期限前でも P の最も大きい語を出す。思い違いの直後の語は、ほかの語より x が大きくなりうる
  let b = bookOf([['wk1', '2026-12-16'], ['wk2', '2026-12-16']]);
  b = answer(answer(b, 'wk1', 'ok', NOW - 60 * 60 * 1000), 'wk2', 'mis', NOW - 60 * 1000);
  assert.equal(lastAnsweredKey(b), 'wk2|名');
  // 陽性対照: 渡さなければ、答えたばかりの wk2 が先頭に来る
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: () => 0 })?.item.key, 'wk2|名');
  const last = lastAnsweredKey(b);
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: () => 0, exclude: new Set([/** @type {string} */ (last)]), lastKey: last })?.item.key, 'wk1|名');
  assert.equal(lastAnsweredKey(bookOf([['a', '2026-12-01']])), undefined);
});

test('新語の枠: 出していない語のうち追加日の最も古い語(同じ日は単語帳の並び順)を出す。出題済みが無ければ必ず新語', () => {
  const b = bookOf([['n2', '2026-12-05'], ['n1', '2026-12-01'], ['n1b', '2026-12-01']]);
  assert.deepEqual(pickNext(b, { scheme: G, now: NOW, rng: noFrame }), { item: scoreOf(b, w('n1'), G, NOW), via: 'new' });
  let b2 = answer(b, 'n1', 'ok', NOW - 100 * H);
  // 枠を使う乱数(0.1 < 0.2)なら新語、使わない乱数なら出題済みの語
  const seq = (/** @type {number[]} */ a) => { let i = 0; return () => a[i++ % a.length]; };
  assert.equal(pickNext(b2, { scheme: C, now: NOW, rng: seq([0.1]) })?.item.key, 'n1b|名');
  assert.equal(pickNext(b2, { scheme: C, now: NOW, rng: seq([0.5]) })?.item.key, 'n1|名');
});

test('新語停止: 期限の来た語の数が、前の学習日の問題数の m 倍を超えると新語の枠を使わない', () => {
  // 前の学習日(12-16)に 2 問。m = 1(案C)なら、期限の来た語が 3 語で止まり、2 語なら止まらない
  let b = bookOf([['a', '2026-12-01'], ['b', '2026-12-01'], ['c', '2026-12-01'], ['new', '2026-12-02']]);
  const d16 = Date.parse('2026-12-16T12:00:00');
  b = answer(answer(b, 'a', 'no', d16), 'b', 'no', d16 + 60 * 1000);
  const now = Date.parse('2026-12-17T12:00:00');
  assert.equal(prevDayCount(b, now), 2);
  const rng = () => 0.1; // 新語の枠を引く
  assert.equal(pickNext(b, { scheme: C, now, rng })?.via, 'new');
  const b3 = answer(b, 'c', 'no', Date.parse('2026-12-15T12:00:00'));
  assert.equal(prevDayCount(b3, now), 2);
  assert.equal(pickNext(b3, { scheme: C, now, rng })?.via, 'score');
});

test('前の学習日が無ければ、新語停止の判定に SCORE_COMMON.PREV_DEFAULT 問を使う。今日の回答は数えない', () => {
  const b = answer(bookOf([['a', '2026-12-01']]), 'a', 'ok', Date.parse('2026-12-17T09:00:00'));
  assert.equal(prevDayCount(b, Date.parse('2026-12-17T12:00:00')), SCORE_COMMON.PREV_DEFAULT);
});

test('今週枠: 最も新しい追加日と、その 6 日前までに足した語から出す(7 日前の語は入らない)', () => {
  const b = bookOf([['old', '2026-12-09'], ['wk1', '2026-12-10'], ['wk2', '2026-12-16']]);
  // 0.0 で今週枠を引く。未出題だけなので、枠の中で追加日の最も古い語
  const p = pickNext(b, { scheme: G, now: NOW, rng: () => 0 });
  assert.equal(p?.via, 'week');
  assert.equal(p?.item.key, 'wk1|名');
  // 陽性対照: 枠を引かなければ、新語の枠で全体の最も古い語
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: noFrame })?.item.key, 'old|名');
});

test('今週枠: 出題済みの語だけなら P の最も大きい語、両方あって期限の来た語があれば確率 0.5 で出題済みの語', () => {
  let b = bookOf([['wk1', '2026-12-15'], ['wk2', '2026-12-16'], ['wk3', '2026-12-16']]);
  b = answer(answer(b, 'wk1', 'no', NOW - 20 * H), 'wk2', 'no', NOW - 2 * H);
  const seq = (/** @type {number[]} */ a) => { let i = 0; return () => a[i++ % a.length]; };
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: seq([0, 0.3]) })?.item.key, 'wk1|名');
  assert.equal(pickNext(b, { scheme: G, now: NOW, rng: seq([0, 0.7]) })?.item.key, 'wk3|名');
  const all = answer(b, 'wk3', 'no', NOW - 1 * H);
  assert.equal(pickNext(all, { scheme: G, now: NOW, rng: () => 0 })?.via, 'week');
  // 案C は今週枠を使わない(w = 0)
  assert.notEqual(pickNext(b, { scheme: C, now: NOW, rng: () => 0 })?.via, 'week');
});

test('INV-5: 単語帳の語だけを出し、意味の無い語と選んだ種別でない語は出さない', () => {
  /** @type {Book} */
  const b = {
    words: [{ en: 'nomean', pos: '名' }, { en: 'deal with', pos: '動詞句', ja: '扱う' }, w('own')],
    added: { 'nomean|名': '2026-12-01', 'deal with|動詞句': '2026-12-01', 'own|名': '2026-12-02' },
    records: { hist: { 'ghost|名': [0] }, self: { 'ghost|名': [0] }, last: { 'ghost|名': iso(NOW - 100 * H) } },
    starred: [],
  };
  const keys = new Set(b.words.map(keyOf));
  for (let i = 0; i < 20; i++) {
    const p = pickNext(b, { scheme: G, now: NOW, rng: Math.random });
    assert.ok(p && keys.has(p.item.key) && p.item.key !== 'nomean|名');
  }
  assert.equal(pickNext(b, { scheme: G, now: NOW, kind: 'word', rng: noFrame })?.item.key, 'own|名');
  assert.equal(pickNext(b, { scheme: G, now: NOW, kind: 'phrase', rng: noFrame })?.item.key, 'deal with|動詞句');
});

test('今日の残り: 案G と案E は x ≥ c、案C は x ≥ 1 の語を数える。期限の来た語と未出題の語も返す', () => {
  let b = bookOf([['a', '2026-12-01'], ['b', '2026-12-01'], ['c', '2026-12-01'], ['n', '2026-12-01']]);
  // 不知の I は G で 2 ln(1/0.74) ≈ 0.602 時間、x ≥ 13 は約 7.8 時間後
  b = answer(answer(answer(b, 'a', 'no', NOW - 10 * H), 'b', 'no', NOW - 3 * H), 'c', 'no', NOW - 0.1 * H);
  assert.deepEqual(scoreSummary(b, G, NOW), { left: 1, due: 2, unseen: 1 });
  assert.deepEqual(scoreSummary(b, C, NOW), { left: 2, due: 2, unseen: 1 });
  assert.deepEqual(scoreSummary(b, E, NOW).left, scoreSummary(b, E, NOW).due);
});
