const CACHE_NAME = "daymark-shell-v1";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const baseUrl = new URL(self.registration.scope);
    const indexUrl = new URL("index.html", baseUrl);
    const response = await fetch(indexUrl, { cache: "no-cache" });
    if (!response.ok) {
      throw new Error(`Could not cache the application shell (${response.status}).`);
    }

    const html = await response.clone().text();
    const cache = await caches.open(CACHE_NAME);
    await cache.put(indexUrl, response);

    const assetUrls = Array.from(
      html.matchAll(/(?:src|href)="([^"]+\.(?:js|css)(?:\?[^"]*)?)"/g),
      (match) => new URL(match[1], baseUrl),
    ).filter((url) => url.origin === baseUrl.origin && url.href.startsWith(baseUrl.href));

    await Promise.all(assetUrls.map(async (url) => {
      const asset = await fetch(url);
      if (!asset.ok) {
        throw new Error(`Could not cache application asset ${url.pathname} (${asset.status}).`);
      }
      await cache.put(url, asset);
    }));

    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(
      cacheNames
        .filter((name) => name.startsWith("daymark-shell-") && name !== CACHE_NAME)
        .map((name) => caches.delete(name)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const scopeUrl = new URL(self.registration.scope);
  const requestUrl = new URL(request.url);
  if (
    request.method !== "GET" ||
    requestUrl.origin !== scopeUrl.origin ||
    !requestUrl.href.startsWith(scopeUrl.href)
  ) {
    return;
  }

  if (request.mode === "navigate") {
    const indexUrl = new URL("index.html", scopeUrl);
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(indexUrl, response.clone());
        }
        return response;
      } catch {
        const cached = await caches.match(indexUrl);
        if (cached) {
          return cached;
        }
        throw new Error("The Daymark application shell is not available offline.");
      }
    })());
    return;
  }

  if (/\.(?:js|css|svg|png|ico|woff2?)$/.test(requestUrl.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) {
        return cached;
      }
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    })());
  }
});
