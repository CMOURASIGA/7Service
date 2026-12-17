// Test-only CSS fallback; keeps the isolated authentication run off Google Fonts.
module.exports = new Proxy(
  {},
  {
    get(_target, url) {
      if (typeof url !== 'string' || !url.startsWith('https://fonts.googleapis.com/css2?'))
        return undefined;
      const family = new URL(url).searchParams.get('family')?.split(':')[0];
      if (!['Geist', 'Geist Mono'].includes(family)) return undefined;
      return "@font-face { font-family: '" + family + "'; src: local('Arial'); }";
    },
  },
);
