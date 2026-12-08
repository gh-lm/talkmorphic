// Play any kept file to check it: a sound plays in place and its button
(function () {
  var PLAY = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
  var STOP = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5"/></svg>';
  var CLOSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var sound = new Audio();
  var playing = null;
  var player = null;

  function face(b, on) {
    var name = b.dataset.name;
    b.innerHTML = (on ? STOP : PLAY) + '<span>' + (on ? tmSay('Stop') : tmSay('Play')) + '</span>';
    b.setAttribute('aria-label', on ? tmSay('Stop {name}', { name: name }) : tmSay('Play {name}', { name: name }));
    b.classList.toggle('is-on', on);
  }

  function stopSound() {
    sound.pause();
    sound.removeAttribute('src');
    if (playing) face(playing, false);
    playing = null;
  }
  sound.addEventListener('ended', stopSound);
  sound.addEventListener('error', stopSound);

  function playSound(b) {
    var again = playing === b;
    stopSound();
    if (again) return;
    playing = b;
    face(b, true);
    sound.src = b.getAttribute('data-preview');
    sound.play().catch(stopSound);
  }

  function build() {
    player = document.createElement('dialog');
    player.className = 'preview-player';
    player.setAttribute('aria-labelledby', 'preview-name');
    player.innerHTML = '<div class="preview-head"><span class="preview-name" id="preview-name"></span><button type="button" class="icon-btn" aria-label="' + tmSay('Close') + '">' + CLOSE + '</button></div><div class="preview-body"></div>';
    player.querySelector('button').addEventListener('click', function () { player.close(); });
    player.addEventListener('click', function (e) { if (e.target === player) player.close(); });
    player.addEventListener('close', function () { player.querySelector('.preview-body').innerHTML = ''; });
    document.body.appendChild(player);
  }

  function show(b) {
    stopSound();
    if (!player) build();
    var kind = b.getAttribute('data-kind');
    var el = document.createElement(kind === 'image' ? 'img' : 'video');
    el.src = b.getAttribute('data-preview');
    if (kind === 'image') el.alt = '';
    else { el.controls = true; el.autoplay = true; el.playsInline = true; }
    player.querySelector('.preview-name').textContent = b.dataset.name;
    var body = player.querySelector('.preview-body');
    body.innerHTML = '';
    body.appendChild(el);
    player.showModal();
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-preview]');
    if (!b) return;
    if (b.getAttribute('data-kind') === 'audio') playSound(b); else show(b);
  });
})();
