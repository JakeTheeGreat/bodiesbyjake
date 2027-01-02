/**
 * Bodies By Jake — top banner rotation.
 *
 * One list, shared by every page. Loaded as a blocking classic script in
 * <head> (no defer/async) so bbjApplyUrgencyBanner exists before the banner
 * is parsed. Each page then calls it from a small inline script immediately
 * after the banner, which updates the text before the browser paints.
 *
 * localStorage key bbj-banner-index holds the index of the message last
 * shown. Each page load advances to the next message that is still active.
 * If localStorage is unavailable or throws, a message is chosen at random
 * and nothing is stored.
 *
 * To feature a newer blog post, change the href on the "latest on the blog"
 * entry (root-relative, e.g. /blog/your-post.html). /blog/ also works.
 * The New Year line hides itself on January 1, 2027 (local time); delete
 * that entry to remove it sooner.
 */
(function (window) {
  'use strict';

  var STORAGE_KEY = 'bbj-banner-index';

  var MESSAGES = [
    {
      text: 'Now booking free in-person fitness assessments in San Antonio',
      href: '/#consult',
      cta: 'Book yours →'
    },
    {
      text: 'Online coaching from $99/mo, train with Jake from anywhere',
      href: '/pricing.html',
      cta: 'See pricing →'
    },
    {
      text: 'New Year, new start. Begin before January 1',
      href: '/#consult',
      cta: 'Start now →',
      until: '2027-01-01'
    },
    {
      text: 'Thee Lower Body Lab: a 4-week foundation for $29',
      href: '/shop.html#programs',
      cta: 'See the program →'
    },
    {
      text: "Read Jake's latest on the blog",
      href: '/blog/what-to-look-for-in-a-personal-trainer-san-antonio.html',
      cta: 'Read the post →'
    },
    {
      text: 'Rated 5.0 on Google · 11 reviews',
      href: '/#reviews',
      cta: 'See reviews →'
    }
  ];

  function isActive(message, now) {
    if (!message.until) return true;
    var parts = String(message.until).split('-');
    if (parts.length !== 3) return true;
    var year = Number(parts[0]);
    var month = Number(parts[1]);
    var day = Number(parts[2]);
    if (!year || !month || !day) return true;
    var end = new Date(year, month - 1, day);
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return today < end;
  }

  function activeMessages(now) {
    var list = [];
    var i;
    for (i = 0; i < MESSAGES.length; i++) {
      if (isActive(MESSAGES[i], now)) list.push({ message: MESSAGES[i], index: i });
    }
    return list;
  }

  function choose(now) {
    var active = activeMessages(now);
    if (!active.length) return null;
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      var prev = -1;
      if (raw != null && /^\d+$/.test(String(raw))) prev = parseInt(raw, 10);
      var chosen = null;
      var j;
      for (j = 0; j < active.length; j++) {
        if (active[j].index > prev) {
          chosen = active[j];
          break;
        }
      }
      if (!chosen) chosen = active[0];
      window.localStorage.setItem(STORAGE_KEY, String(chosen.index));
      return chosen;
    } catch (err) {
      return active[Math.floor(Math.random() * active.length)];
    }
  }

  function apply(banner, now) {
    if (!banner) return null;
    var chosen = choose(now || new Date());
    if (!chosen) return null;
    var text = banner.querySelector('.urgency-text');
    var link = banner.querySelector('a');
    if (text) text.textContent = chosen.message.text;
    if (link) {
      link.setAttribute('href', chosen.message.href);
      link.textContent = chosen.message.cta;
    }
    if (banner.setAttribute) banner.setAttribute('data-bbj-banner-index', String(chosen.index));
    return chosen;
  }

  window.bbjApplyUrgencyBanner = apply;
})(window);
