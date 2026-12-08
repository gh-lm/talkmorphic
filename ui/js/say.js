/* The page's language for its own scripts: tmSay('English', { blank }) and tmSay.n(n, one, other), from the words the page carries (lib/say.js). */
(function () {
  'use strict';
  var block = document.getElementById('tm-words');
  var data = { lang: 'en', words: {} };
  try { if (block) data = JSON.parse(block.textContent); } catch (e) { }
  var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var fill = function (text, blanks) {
    return String(text).replace(/\{(\w+)\}/g, function (m, k) { return blanks && has(blanks, k) ? String(blanks[k]) : m; });
  };
  var own = function (k) { return has(data.words, k) ? data.words[k] : undefined; };
  window.tmSay = function (english, blanks) { var hit = own(english); return fill(typeof hit === 'string' ? hit : english, blanks); };
  window.tmSay.n = function (n, one, other, blanks) {
    var all = Object.assign({ n: n }, blanks || {});
    var hit = own(other);
    if (hit && typeof hit === 'object') return fill(hit[new Intl.PluralRules(data.lang).select(Number(n))] || hit.other, all);
    return fill(Number(n) === 1 ? one : other, all);
  };
  window.tmSay.lang = data.lang;
}());
