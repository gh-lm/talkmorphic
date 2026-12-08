// A copy button (data-copy names what it copies), and a code box that selects itself on a press (data-select).
(function () {
  document.addEventListener('click', function (e) {
    var box = e.target.closest && e.target.closest('textarea[data-select]');
    if (box) { box.select(); return; }
    var b = e.target.closest && e.target.closest('[data-copy]');
    if (!b || b.closest('[data-once]')) return;
    var el = document.querySelector(b.getAttribute('data-copy'));
    if (!el || !navigator.clipboard) return;
    navigator.clipboard.writeText(el.textContent).then(function () {
      var words = b.querySelector('span');
      var was = words ? words.textContent : '';
      if (words) words.textContent = tmSay('Copied');
      b.classList.add('is-on');
      setTimeout(function () { b.classList.remove('is-on'); if (words) words.textContent = was; }, 1500);
    });
  });
})();
