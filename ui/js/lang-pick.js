/* The language box at the top of a page: laid over the page, one open at a time, shut by a press anywhere else or Escape. */
(function () {
  'use strict';
  var menus = Array.prototype.slice.call(document.querySelectorAll('details.lang-menu'));
  if (!menus.length) return;
  function shut(except) { menus.forEach(function (m) { if (m !== except) m.open = false; }); }
  menus.forEach(function (m) {
    m.addEventListener('toggle', function () {
      if (!m.open) return;
      shut(m);
      var box = m.querySelector('.lang-box');
      box.style.right = '';
      var left = box.getBoundingClientRect().left;
      if (left < 8) box.style.right = (left - 8) + 'px';
    });
  });
  document.addEventListener('click', function (e) {
    menus.forEach(function (m) { if (m.open && !m.contains(e.target)) m.open = false; });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    menus.forEach(function (m) { if (m.open) { m.open = false; m.querySelector('summary').focus(); } });
  });
}());
