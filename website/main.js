(() => {
  'use strict';
  const root = document.documentElement;
  const themeButton = document.getElementById('theme-toggle');
  const features = {
    chat: {
      image: 'chat-dark.png',
      lightImage: 'chat-light.png',
      alt: '微光笔记群聊中，产品经理、设计师和工程师讨论首版功能',
      description: '在群里 @ 产品经理和设计师，一起定下微光笔记首版要做的三件事。',
    },
    code: {
      image: 'terminal.png',
      lightImage: 'terminal-light.png',
      alt: '微光笔记项目下的三个开发会话，当前 ACP 桌面端显示快速记录入口的实现结果',
      description: '同一项目下，用终端跑命令，切到 ACP 桌面端继续讨论刚改好的快速记录入口。',
    },
    multiscreen: {
      image: 'multiscreen.png',
      lightImage: 'multiscreen-light.png',
      alt: '微光笔记三分屏：左上是 Codex 终端的草稿保存改动，左下是 Claude Code 终端的回归测试，右侧是 ACP 桌面端的交付小结',
      description: '拖动标签自由分屏：左上改代码，左下跑测试，右侧在 ACP 桌面端整理交付小结。',
    },
    work: {
      image: 'schedules.png',
      lightImage: 'schedules-light.png',
      alt: '每周发布小结的执行联系人、重复间隔和两次历史执行记录',
      description: '让产品经理每周整理一次发布小结，从历史执行记录回到当次会话。',
    },
    claw: {
      image: 'git.png',
      lightImage: 'git-light.png',
      alt: 'QuickNote.tsx 的左右差异对比，右侧显示分支、文件更改和提交历史',
      description: '打开 QuickNote.tsx，并排核对改动，再从同一工作区暂存、提交和同步。',
    },
    bot: {
      image: 'connections.png',
      lightImage: 'connections-light.png',
      alt: '连接列表中的微信与飞书，以及飞书私聊绑定到快速记录 ACP 会话的详情',
      description: '把微信或飞书接到聊天或已开启的 ACP 会话，在手机上接着问开发进度。',
    },
  };
  let activeFeature = 'chat';
  const featureImage = document.getElementById('feature-image');
  const tabs = Array.from(document.querySelectorAll('[data-feature]'));
  const showcase = document.querySelector('.preview-window');
  const carouselButton = document.getElementById('carousel-toggle');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let carouselPaused = reducedMotion.matches;
  let carouselHovered = window.matchMedia('(hover: hover)').matches && showcase.matches(':hover');
  const carouselInterval = 3000;
  let carouselFrame;
  let carouselElapsed = 0;
  let carouselLastTick = 0;
  const paintProgress = () => {
    showcase.style.setProperty(
      '--carousel-progress',
      String(Math.min(1, carouselElapsed / carouselInterval)),
    );
  };
  const advanceRotation = (now) => {
    carouselElapsed += now - carouselLastTick;
    carouselLastTick = now;
    if (carouselElapsed >= carouselInterval) {
      const currentIndex = tabs.findIndex((tab) => tab.dataset.feature === activeFeature);
      activeFeature = tabs[(currentIndex + 1) % tabs.length].dataset.feature;
      carouselElapsed = 0;
      renderFeature();
    }
    paintProgress();
    carouselFrame = window.requestAnimationFrame(advanceRotation);
  };
  const scheduleRotation = () => {
    window.cancelAnimationFrame(carouselFrame);
    carouselButton.textContent = carouselPaused ? '播放轮播' : '暂停轮播';
    carouselButton.setAttribute('aria-label', carouselPaused ? '开始自动轮播' : '暂停自动轮播');
    const reading = showcase.querySelector(':focus-visible');
    const rotating = !carouselPaused && !carouselHovered && !reading && !document.hidden;
    document.getElementById('feature-description').setAttribute('aria-live', rotating ? 'off' : 'polite');
    paintProgress();
    if (!rotating) return;
    carouselLastTick = performance.now();
    carouselFrame = window.requestAnimationFrame(advanceRotation);
  };
  const renderFeature = () => {
    const item = features[activeFeature];
    featureImage.src = `./assets/${root.dataset.theme === 'light' && item.lightImage ? item.lightImage : item.image}`;
    document.getElementById('feature-original').href = featureImage.src;
    featureImage.alt = item.alt;
    document.getElementById('feature-description').textContent = item.description;
    document.getElementById('feature-panel').setAttribute('aria-labelledby', `tab-${activeFeature}`);
    tabs.forEach((tab) => {
      const selected = tab.dataset.feature === activeFeature;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
  };
  const setTheme = (theme) => {
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    themeButton.setAttribute('aria-label', `切换到${root.dataset.theme === 'dark' ? '浅' : '深'}色主题`);
    document.querySelector('meta[name="theme-color"]').content =
      root.dataset.theme === 'dark' ? '#0a0a0a' : '#fafafa';
    renderFeature();
  };
  setTheme(root.dataset.theme);
  themeButton.addEventListener('click', () => {
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(theme);
    try {
      localStorage.setItem('yispace-website-theme', theme);
    } catch {
      /* Keep this visit's selection. */
    }
  });
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => {
      activeFeature = tab.dataset.feature;
      carouselElapsed = 0;
      renderFeature();
      scheduleRotation();
    });
    tab.addEventListener('keydown', (event) => {
      const next =
        event.key === 'ArrowRight'
          ? (index + 1) % tabs.length
          : event.key === 'ArrowLeft'
            ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : -1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    });
  });
  carouselButton.addEventListener('click', () => {
    carouselPaused = !carouselPaused;
    scheduleRotation();
  });
  showcase.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'mouse') return;
    carouselHovered = true;
    scheduleRotation();
  });
  showcase.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    carouselHovered = false;
    scheduleRotation();
  });
  showcase.addEventListener('focusin', scheduleRotation);
  showcase.addEventListener('focusout', () => window.setTimeout(scheduleRotation, 0));
  document.addEventListener('visibilitychange', scheduleRotation);
  reducedMotion.addEventListener('change', (event) => {
    carouselPaused = event.matches;
    scheduleRotation();
  });
  scheduleRotation();

  const menuButton = document.getElementById('menu-toggle');
  const menu = document.getElementById('nav-links');
  const closeMenu = () => {
    menu.classList.remove('is-open');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', '打开导航菜单');
  };
  menuButton.addEventListener('click', () => {
    const open = menu.classList.toggle('is-open');
    menuButton.setAttribute('aria-expanded', String(open));
    menuButton.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  });
  menu.addEventListener('click', (event) => {
    if (event.target.closest('a')) closeMenu();
  });
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target) && !menuButton.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.classList.contains('is-open')) {
      closeMenu();
      menuButton.focus();
    }
  });
  window.matchMedia('(min-width: 721px)').addEventListener('change', (event) => {
    if (event.matches) closeMenu();
  });
  document.getElementById('year').textContent = String(new Date().getFullYear());

  const sources = {
    default: 'https://cnb.cool/yxai_chat/yi-space/-/releases',
    github: 'https://github.com/ccnetcore/yi-space/releases',
  };
  const selectSource = (source) => {
    const page = sources[source] ?? sources.default;
    document.querySelectorAll('[data-source]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.source === source));
    });
    document.querySelectorAll('[data-download-link]').forEach((link) => {
      link.href = page + '/latest';
    });
    document.getElementById('all-releases-link').href = page;
  };
  document.querySelectorAll('[data-source]').forEach((button) => {
    button.addEventListener('click', () => selectSource(button.dataset.source));
  });
  selectSource('default');
})();
