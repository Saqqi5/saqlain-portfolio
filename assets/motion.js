/* Motion layer for portfolio.saqlyn.com — in-page anchors and a lazy-loaded
   Three.js hero wireframe (the one hero moment). Vanilla, no bundler.
   NOTE (2026-12-01): Lenis smooth scroll was REMOVED — on desktop it made
   wheel scrolling slow and delayed (every scroll took ~1.1s to finish).
   Native scrolling is instant; anchors still jump smoothly via the
   fallback below.
   NOTE (2026-12-22 unslop): hero parallax and footer entrance removed;
   GSAP ScrollTrigger now only drives the wireframe's scroll rotation. */
(function () {
  'use strict';

  var reduce = !!(window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (reduce) return;

  /* ================= In-page anchors =================
     One-off smooth jumps only (nav, hero CTAs, back-to-top) — native
     wheel/touch scrolling stays untouched and instant. */
  document.querySelectorAll('a[href^="#"]').forEach(function (a) {
    a.addEventListener('click', function (event) {
      var id = a.getAttribute('href');
      if (!id || id === '#') return;
      var target = document.querySelector(id);
      if (!target) return; /* let the browser handle unknown anchors */
      event.preventDefault();
      target.scrollIntoView({ behavior: 'smooth' });
    });
  });

  /* ================= Three.js hero wireframe (lazy) ================= */
  var hero = document.querySelector('.hero');
  var mount = document.querySelector('.hero-3d');
  if (!hero || !mount) return;

  function themeColors() {
    return document.documentElement.dataset.theme === 'light'
      ? { outer: 0x0b7a5c, inner: 0x8aa79a }   /* deep accent on light bg */
      : { outer: 0x20c997, inner: 0x5f7a6e };  /* Saqlyn signal green + muted ink */
  }

  var started = false;
  var io = new IntersectionObserver(function (entries) {
    if (entries[0].isIntersecting && !started) {
      started = true;
      io.disconnect();
      initThree();
    }
  }, { rootMargin: '200px' });
  io.observe(hero);

  function initThree() {
    import('three').then(function (THREE) {
      var renderer;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      } catch (err) { return; } /* no WebGL: hero works fine without 3D */
      var small = window.innerWidth < 768;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.5 : 2));
      renderer.setClearColor(0x000000, 0);
      mount.appendChild(renderer.domElement);

      var scene = new THREE.Scene();
      var camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
      camera.position.z = 4.4;

      var group = new THREE.Group();
      var colors = themeColors();
      var outerMat = new THREE.MeshBasicMaterial({
        color: colors.outer, wireframe: true, transparent: true, opacity: 0.55
      });
      var innerMat = new THREE.MeshBasicMaterial({
        color: colors.inner, wireframe: true, transparent: true, opacity: 0.7
      });
      var outer = new THREE.Mesh(new THREE.IcosahedronGeometry(1.45, 0), outerMat);
      var inner = new THREE.Mesh(new THREE.OctahedronGeometry(0.8, 0), innerMat);
      group.add(outer);
      group.add(inner);
      group.rotation.set(0.35, 0.6, 0.12);
      scene.add(group);

      /* Scroll-driven rotation: one full turn across the hero scroll. */
      if (window.gsap && window.ScrollTrigger) {
        window.gsap.registerPlugin(window.ScrollTrigger);
        window.gsap.to(group.rotation, {
          y: '+=6.283',
          ease: 'none',
          scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true }
        });
      }

      function resize() {
        var w = mount.clientWidth || 320;
        var h = mount.clientHeight || 320;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      resize();
      window.addEventListener('resize', resize);

      /* Theme toggle re-colors the wireframe to match the theme. */
      var toggle = document.querySelector('.theme-toggle');
      if (toggle) {
        toggle.addEventListener('click', function () {
          setTimeout(function () {
            var c = themeColors();
            outerMat.color.setHex(c.outer);
            innerMat.color.setHex(c.inner);
          }, 0);
        });
      }

      /* Pause rendering when the hero is off-screen or the tab is hidden. */
      var visible = true;
      var heroIO = new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
      }, { threshold: 0 });
      heroIO.observe(hero);

      var clock = new THREE.Clock();
      (function tick() {
        requestAnimationFrame(tick);
        if (!visible || document.hidden) return;
        var dt = Math.min(clock.getDelta(), 0.05);
        outer.rotation.y += dt * 0.25;   /* slow idle spin */
        outer.rotation.x += dt * 0.08;
        inner.rotation.y -= dt * 0.4;
        inner.rotation.z += dt * 0.12;
        renderer.render(scene, camera);
      })();
    }).catch(function () { /* Three failed to load: hero works without 3D */ });
  }
})();
