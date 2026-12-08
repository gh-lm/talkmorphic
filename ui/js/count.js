// Live "212 of 300 characters" beside a limited box's label, shown in the
(function () {
  'use strict';
  function init(line) {
    var box = document.getElementById(line.getAttribute('data-count-for'));
    var live = document.getElementById(box ? box.id + '-live' : '');
    var max = Number(line.getAttribute('data-max'));
    if (!box || !max) return;
    var state = null;
    function update() {
      var n = box.value.replace(/\r\n/g, '\n').length;
      var over = n > max;
      line.textContent = over ? tmSay('{n} over limit', { n: n - max }) : tmSay('{n} of {max}', { n: n, max: max });
      var next = over ? 'over' : (n >= max * 0.9 ? 'near' : '');
      line.classList.toggle('is-over', over);
      line.classList.toggle('is-near', next === 'near');
      if (state !== null && next !== state && live) {
        live.textContent = next === 'over' ? tmSay('{n} over limit', { n: n - max }) : next === 'near' ? tmSay('{n} left', { n: max - n }) : '';
      }
      state = next;
    }
    box.addEventListener('input', update);
    box.addEventListener('change', update);
    update();
  }
  function all() { document.querySelectorAll('[data-count-for]').forEach(init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', all); else all();
})();
