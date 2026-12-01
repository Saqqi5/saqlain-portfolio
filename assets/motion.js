/* Motion layer for saqlyn.com — Lenis smooth scroll, GSAP ScrollTrigger
   reveals/parallax, and a lazy-loaded Three.js hero wireframe.
   Vanilla, no bundler. Loads after gsap / ScrollTrigger / lenis.
   - Lenis: site-wide smooth scroll (native scroll kept, so the existing
     back-to-top button and .reveal IntersectionObserver keep working).
   - ScrollTrigger: ONLY on elements the existing .reveal / FadeContent
     system does not animate (.hero-bg parallax, .footer-inner entrance).
     Nothing is double-hidden.
   - Three.js: lazy-loaded (dynamic import via importmap) only when the
     hero is near the viewport; simple wireframe geometry, DPR capped,
     rendering paused off-screen / when the tab is hidden.
   - prefers-reduced-motion: this whole file bails out early; the base
     site (incl. the reduced-motion rules in styles.css) is untouched.
   Brand gradient only: sky #38bdf8 -> violet #a78bfa (deeper blues in
   light theme for contrast). No green anywhere here. */
(function () {
  'use strict';

  var reduce = !!(window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (reduce) return;

  /* ================= Lenis smooth scroll ================= */
  var lenis = null;
  if (window.Lenis) {
    try {
      lenis = new Lenis({ duration: 1.1, smoothWheel: true });
      if (window.gsap) {
        lenis.on('scroll', function () {
          if (window.ScrollTrigger) window.ScrollTrigger.update();
        });
        window.gsap.ticker.add(function (time) { lenis.raf(time * 1000); });
        window.gsap.ticker.lagSmoothing(0);
      } else {
        var rafLoop = function (time) { lenis.raf(time); requestAnimationFrame(rafLoop); };
        requestAnimationFrame(rafLoop);
      }
      /* Smooth-scroll in-page anchors (nav, hero CTAs, back-to-top). */
      document.querySelectorAll('a[href^="#"]').forEach(function (a) {
        a.addEventListener('click', function (event) {
          var id = a.getAttribute('href');
          if (!id || id === '#') return;
          var target = document.querySelector(id);
          if (!target) return; /* let the browser handle unknown anchors */
          event.preventDefault();
          lenis.scrollTo(target, { offset: -70 });
        });
      });
    } catch (err) { lenis = null; }
  }

  /* ================= GSAP ScrollTrigger ================= */
  if (window.gsap && window.ScrollTrigger) {
    window.gsap.registerPlugin(window.ScrollTrigger);
    /* Hero background parallax — transform only, never opacity, and
       .hero-bg has no .reveal on it, so nothing fights the old system. */
    window.gsap.to('.hero-bg', {
      yPercent: 18,
      ease: 'none',
      scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true }
    });
    /* Footer entrance — .footer-inner has no .reveal / data-fade, so this
       is the only animation it gets. */
    window.gsap.from('.footer-inner', {
      opacity: 0,
      y: 24,
      duration: 0.9,
      ease: 'power2.out',
      scrollTrigger: { trigger: '.footer', start: 'top 92%' }
    });
  }

  /* ================= Three.js hero wireframe (lazy) ================= */
  var hero = document.querySelector('.hero');
  var mount = document.querySelector('.hero-3d');
  if (!hero || !mount) return;

  function themeColors() {
    return document.documentElement.dataset.theme === 'light'
      ? { outer: 0x0284c7, inner: 0x7c3aed }   /* deeper blues on light bg */
      : { outer: 0x38bdf8, inner: 0xa78bfa };  /* brand sky -> violet */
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
