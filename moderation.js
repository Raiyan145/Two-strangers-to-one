'use strict';
/*
 * Message moderation.
 *  1. Links, e-mails and phone numbers are always hidden.
 *  2. Social-media names / @handles are hidden until the chat has 10+ messages.
 *  3. Abusive words (English, Bangla, Banglish) are cut out automatically.
 *
 * To extend the filter, add words to the arrays below.
 * A trailing "*" means "also match longer forms" (e.g. "fuck*" -> fucking, fucker).
 */

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const normDigits = (s) => s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));

// ---------- abusive word lists ----------
const LATIN_WORDS = [
  // English
  'fuck*', 'motherfucker*', 'bitch*', 'asshole*', 'bastard*', 'pussy', 'dick', 'dickhead*',
  'cunt*', 'whore*', 'slut*', 'nigga*', 'nigger*', 'porn*', 'nudes', 'nude',
  // Banglish
  'chud*', 'chod*', 'chuda*', 'madarchod*', 'maderchod*', 'bokachoda*', 'bokachuda*', 'bokacoda*',
  'harami*', 'haramjada*', 'haramzada*', 'haramjadi*', 'khanki*', 'khankir*', 'khankee*',
  'magi', 'maagi', 'magir*', 'bessha*', 'beshya*', 'beshsha*', 'randi*',
  'kutta*', 'kuttar*', 'kuttir*', 'kuttari*', 'shuor*', 'shuar*', 'suor*', 'shuyor*',
  'gandu*', 'gaandu*', 'bal', 'baal', 'balpaka*', 'balchhal*', 'baler',
  'hijra*', 'bsdk', 'lowda', 'lauda', 'loda',
];

const BN_WORDS = [
  'চুদ*', 'চোদা*', 'চোদি*', 'চোদন*', 'চোদ', 'চুদি*', 'চুদা*',
  'মাগি*', 'মাগী*', 'মাগির*', 'খানকি*', 'খানকী*', 'খানকির*',
  'বেশ্যা*', 'বেশ্য*', 'রান্ডি*', 'রাণ্ডি*', 'রান্ড*',
  'হারামি*', 'হারামজাদা*', 'হারামজাদি*', 'হারামজাদী*',
  'কুত্তা*', 'কুত্তি*', 'কুত্তার*', 'কুকুরের বাচ্চা',
  'শুয়োর*', 'শুওর*', 'শুয়ার*', 'গান্ডু*', 'গাণ্ডু*', 'গাঁড়*', 'গাড়*',
  'মাদারচোদ*', 'মাদারচুদ*', 'বোকাচোদা*', 'বোকাচুদা*',
  'বাল', 'বালের', 'বালে', 'বালটা', 'পোদ', 'পোদে', 'পোঁদ*', 'হিজড়া*', 'হিজরা*',
  'ধোন', 'ধোনে', 'ধোনের', 'পুটকি*', 'পুটকী*', 'নুনু',
];

const LEET = { a: '[a4@]', e: '[e3]', i: '[i1!|]', o: '[o0]', s: '[s5$]', t: '[t7]', u: '[uv]', l: '[l1]' };
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function buildLatin(entry) {
  const open = entry.endsWith('*');
  const word = open ? entry.slice(0, -1) : entry;
  const allowRepeat = word.length >= 5; // short words must match exactly ("bal" != "ball")
  const body = [...word]
    .map((ch) => (LEET[ch] || escapeRe(ch)) + (allowRepeat ? '+' : ''))
    .join('[\\s._*\\-]{0,2}');
  return `(?<![a-z0-9])${body}${open ? '[a-z]*' : ''}(?![a-z0-9])`;
}
function buildBn(entry) {
  const open = entry.endsWith('*');
  const word = open ? entry.slice(0, -1) : entry;
  return `(?<![\\p{L}\\p{M}])${escapeRe(word)}${open ? '[\\p{L}\\p{M}]*' : '(?![\\p{L}\\p{M}])'}`;
}
const LATIN_RE = new RegExp([...new Set(LATIN_WORDS)].map(buildLatin).join('|'), 'giu');
const BN_RE = new RegExp(BN_WORDS.map(buildBn).join('|'), 'giu');

// ---------- contact info ----------
const URL_RE = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]{2,}\.(?:com|net|org|io|me|bd|co|xyz|link|ly|gg|tv|app|info|site|online)\b\S*/giu;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/gu;
const PHONE_RE = /(?:\+?\d[\s\-.()]*){7,}/gu;
const SOCIAL_RE = new RegExp(
  '(?<![a-z0-9])(?:insta(?:gram)?|ig|fb|facebook|whats\\s?app|telegram|snap(?:chat)?|messenger|discord|tiktok|twitter|viber|wechat)(?![a-z0-9])' +
    '|@[a-z0-9_.]{3,}' +
    '|ইনস্টাগ্রাম|ইন্সটাগ্রাম|ফেসবুক|হোয়াটসঅ্যাপ|হোয়াটসএপ|টেলিগ্রাম|স্ন্যাপচ্যাট|মেসেঞ্জার|ইমো',
  'giu'
);

const HIDDEN = '[hidden]';
const stars = (m) => '*'.repeat(Math.min(Math.max(m.length, 3), 8));

/**
 * @param {string} input     raw message
 * @param {number} sentSoFar number of messages already sent in this chat (both sides)
 * @returns {{text:string, abusive:boolean, hidden:boolean, changed:boolean}}
 */
function moderate(input, sentSoFar = 0) {
  let text = String(input);
  let hidden = false;
  let abusive = false;

  // 1. contact info (digits first, using a normalized copy so Bangla digits count too)
  const digitsNorm = normDigits(text);
  const spans = [];
  for (const m of digitsNorm.matchAll(PHONE_RE)) {
    const digitCount = (m[0].match(/\d/g) || []).length;
    if (digitCount >= 7) {
      const trail = (m[0].match(/[\s\-.()]*$/) || [''])[0].length;
      spans.push([m.index, m.index + m[0].length - trail]);
    }
  }
  if (spans.length) {
    let out = '';
    let last = 0;
    for (const [s, e] of spans) { out += text.slice(last, s) + HIDDEN; last = e; }
    text = out + text.slice(last);
    hidden = true;
  }
  for (const re of [EMAIL_RE, URL_RE]) {
    text = text.replace(re, () => { hidden = true; return HIDDEN; });
  }
  if (sentSoFar < 10) {
    text = text.replace(SOCIAL_RE, () => { hidden = true; return HIDDEN; });
  }

  // 2. abusive words (check original-casing text, replace with stars)
  const cut = (m) => { abusive = true; return stars(m); };
  text = text.replace(LATIN_RE, cut).replace(BN_RE, cut);

  return { text, abusive, hidden, changed: abusive || hidden };
}

module.exports = { moderate };
