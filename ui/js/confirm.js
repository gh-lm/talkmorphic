// A button that destroys asks twice: the first press shows what will
(function () {
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button[data-confirm]');
    if (!b) return;
    if (b.classList.contains('is-armed')) return;
    e.preventDefault();
    var words = b.querySelector('span') || b;
    var was = words.textContent;
    words.textContent = b.getAttribute('data-confirm');
    b.classList.add('is-armed');
    setTimeout(function () { b.classList.remove('is-armed'); words.textContent = was; }, 5000);
  });
})();
