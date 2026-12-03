// Run in the browser console (or via CDP) at desktop and mobile widths.
(() => {
  const failures = [];
  const check = (condition, message) => { if (!condition) failures.push(message); };
  const style = (selector) => {
    const element = document.querySelector(selector);
    return element ? getComputedStyle(element) : null;
  };
  const hero = style('.home-hero');
  if (hero) {
    check(parseFloat(hero.minHeight) === 0, 'Homepage must not force a full-screen blank area');
    const title = style('.home-title');
    check(parseFloat(title.fontSize) <= (innerWidth <= 700 ? 112 : 176), 'Homepage name should be smaller');
    document.querySelectorAll('.numbered-section').forEach((section) => {
      check(parseFloat(getComputedStyle(section).paddingTop) <= 72, 'Homepage section padding should be compact');
    });
  }
  for (const selector of ['.page-heading', '.project-hero', '.page-section']) {
    const value = style(selector);
    if (value) check(parseFloat(value.paddingTop) <= 80, `${selector} top spacing should be compact`);
  }
  check(document.documentElement.scrollWidth <= innerWidth, 'Page must not overflow horizontally');
  check(document.querySelector('h1')?.textContent.trim().length > 0, 'Page title must remain visible');
  return { url: location.href, width: innerWidth, failures, passed: failures.length === 0 };
})()
