/* 启动层上浮灰烬：参考代码 initAshParticles 直搬，作用域收进 #boot。
   主场景天气层（scenes/fx/ash.js）在 #boot 下面被盖住，启动层自己跑一层。
   #boot 被移除（进入游戏）后自动停，不碰主程序。 */
(function () {
  function init() {
    var canvas = document.getElementById('bootAsh');
    if (!canvas) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var width = 0, height = 0;
    var particles = [];
    var PARTICLE_COUNT = 38;
    var raf = 0;

    function resize() {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    }

    function reset(p, initial) {
      p.x = Math.random() * width;
      p.y = initial ? Math.random() * height : height + 10;
      p.size = Math.random() * 1.6 + 0.4;
      p.speedY = -(Math.random() * 0.35 + 0.12); // 缓缓向上飘散
      p.speedX = (Math.random() - 0.5) * 0.28;
      p.wobble = Math.random() * Math.PI * 2;
      p.wobbleSpeed = Math.random() * 0.015 + 0.005;
      // 参考原值：约 22% 微尘带暗红余烬色，其余为冷灰尘埃
      p.isEmber = Math.random() > 0.78;
      p.alpha = Math.random() * 0.32 + 0.06;
    }

    function setup() {
      resize();
      particles = [];
      for (var i = 0; i < PARTICLE_COUNT; i++) {
        var p = {};
        reset(p, true);
        particles.push(p);
      }
    }

    function animate() {
      // #boot 已被移除（进入游戏）就停，不再占帧
      if (!canvas.isConnected) return;
      ctx.clearRect(0, 0, width, height);
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        p.wobble += p.wobbleSpeed;
        p.x += p.speedX + Math.sin(p.wobble) * 0.15;
        p.y += p.speedY;
        if (p.y < -10 || p.x < -10 || p.x > width + 10) reset(p, false);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        if (p.isEmber) {
          ctx.fillStyle = 'rgba(217, 56, 41, ' + (p.alpha * 1.25) + ')';
        } else {
          ctx.fillStyle = 'rgba(175, 168, 160, ' + (p.alpha * 0.65) + ')';
        }
        ctx.fill();
      }
      raf = requestAnimationFrame(animate);
    }

    window.addEventListener('resize', resize);
    setup();
    if (raf) cancelAnimationFrame(raf);
    animate();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
