/* 시작 화면은 가볍게, 큰 데이터는 필요한 탭에서만 불러옵니다. */
(async function () {
  const config = window.LUCKY645_SUPABASE;
  if (!config?.url || !config?.publishableKey) return;

  const headers = { apikey: config.publishableKey, Authorization: `Bearer ${config.publishableKey}` };
  const cachePrefix = "lucky645-supabase-";
  const cacheRead = (name, maxAge) => {
    try {
      const saved = JSON.parse(localStorage.getItem(cachePrefix + name));
      return saved && Date.now() - saved.savedAt < maxAge ? saved.value : null;
    } catch (_) { return null; }
  };
  const cacheWrite = (name, value) => {
    try { localStorage.setItem(cachePrefix + name, JSON.stringify({ savedAt: Date.now(), value })); } catch (_) {}
  };

  async function getRows(table, select, order, offset = 0, limit = 1000, count = false, filters = "") {
    const response = await fetch(
      `${config.url}/rest/v1/${table}?select=${encodeURIComponent(select)}&order=${encodeURIComponent(order)}&limit=${limit}&offset=${offset}${filters}`,
      { headers: count ? { ...headers, Prefer: "count=exact" } : headers, cache: "no-store" }
    );
    if (!response.ok) throw new Error(`${table}: ${response.status}`);
    return { rows: await response.json(), contentRange: response.headers.get("content-range") };
  }

  async function getAllRows(table, select, order) {
    const pageSize = 1000;
    const first = await getRows(table, select, order, 0, pageSize, true);
    const total = Number(first.contentRange?.match(/\/(\d+)$/)?.[1] || first.rows.length);
    if (total <= pageSize) return first.rows;
    const offsets = [];
    for (let offset = pageSize; offset < total; offset += pageSize) offsets.push(offset);
    const pages = [];
    for (let index = 0; index < offsets.length; index += 6) {
      const batch = await Promise.all(offsets.slice(index, index + 6).map(async (offset) => (await getRows(table, select, order, offset, pageSize)).rows));
      pages.push(...batch.flat());
    }
    return [...first.rows, ...pages];
  }

  function drawFromRow(row) {
    const result = { 회차: String(row.round), 추첨일: String(row.draw_date || "").slice(0, 10), 보너스: String(row.bonus), 총판매액: String(row.total_sales || "") };
    (row.numbers || []).forEach((number, index) => { result[`번호${index + 1}`] = String(number); });
    (row.divisions || []).forEach((division, index) => {
      const rank = index + 1;
      result[`${rank}등당첨자수`] = String(division.winners || "");
      result[`${rank}등1인당당첨금`] = String(division.prize || "");
    });
    return result;
  }

  function applyDraws(rows) {
    if (!rows?.length) return;
    const merged = new Map(draws.map((draw) => [String(draw.회차), draw]));
    rows.forEach((row) => merged.set(String(row.round), drawFromRow(row)));
    draws = [...merged.values()].sort((a, b) => Number(a.회차) - Number(b.회차));
    /* 보이지 않는 화면까지 한꺼번에 다시 만들면 휴대폰 터치가 끊길 수 있습니다. */
    const activeView = document.querySelector('.view.active')?.id;
    if (activeView === "history") {
      // index.html 안의 목록 렌더러가 최신 draws로 다시 만들게 합니다.
      document.getElementById("search")?.dispatchEvent(new Event("input"));
    }
    else if (activeView === "manual") manual();
    else if (activeView === "mine") mine();
    else if (activeView === "stores") stores();
    else home();
  }

  function applyWinningStores(rows) {
    if (!rows?.length) return;
    const rounds = {};
    rows.forEach((row) => {
      const round = String(row.round);
      const tier = Number(row.rank) === 2 ? "second" : "first";
      if (!rounds[round]) rounds[round] = { first: [], second: [] };
      rounds[round][tier].push({ name: row.name, address: row.address || "", combination: row.combination || "구분 없음" });
    });
    window.WINNING_STORES = { updatedAt: new Date().toLocaleDateString("ko-KR"), source: "Supabase", rounds };
    stores();
  }

  let winningStoresLoading = null;
  window.loadWinningStores = async function (forceRefresh = false) {
    // 홈의 업데이트 버튼에서는 이전 조회 결과를 무시하고 다시 불러옵니다.
    if (forceRefresh) winningStoresLoading = null;
    if (winningStoresLoading) return winningStoresLoading;
    winningStoresLoading = (async () => {
      const cached = forceRefresh ? null : cacheRead("winning-stores-v1", 24 * 60 * 60 * 1000);
      if (cached) applyWinningStores(cached);
      try {
        const rows = await getAllRows("winning_stores", "round,rank,name,address,combination", "round.asc");
        applyWinningStores(rows);
        cacheWrite("winning-stores-v1", rows);
      } catch (_) { console.info("Supabase 당첨판매점 데이터를 아직 불러오지 못했습니다."); }
    })();
    return winningStoresLoading;
  };

  let retailersLoading = null;
  window.loadNearbyRetailers = async function () {
    if (window.NEARBY_RETAILERS?.length) return window.NEARBY_RETAILERS;
    if (retailersLoading) return retailersLoading;
    retailersLoading = (async () => {
      try {
        const retailers = await getAllRows("lotto_retailers", "name,address,latitude,longitude", "source_no.asc");
        const normalizeName = (value) => String(value || "").toLowerCase().replace(/[\s·ㆍ()\-]/g, "");
        const baseAddress = (value) => {
          const parts = String(value || "").replace(/\([^)]*\)/g, " ").trim().split(/\s+/);
          const building = parts.findIndex((part) => /^\d+(?:-\d+)?$/.test(part));
          return parts.slice(0, building >= 0 ? building + 1 : Math.min(parts.length, 5)).join("").toLowerCase();
        };
        const known = new Set();
        window.NEARBY_RETAILERS = retailers.filter((retailer) => {
          const key = `${normalizeName(retailer.name)}|${baseAddress(retailer.address)}`;
          if (known.has(key)) return false;
          known.add(key);
          return true;
        });
        if (typeof showNearby === "function" && nearbyPosition) showNearby();
        return window.NEARBY_RETAILERS;
      } catch (_) {
        console.info("Supabase 전국 판매점 위치 데이터를 아직 불러오지 못했습니다.");
        return [];
      }
    })();
    return retailersLoading;
  };

  // 1238회 이후 회차는 네트워크를 기다리지 않고 즉시 반영합니다.
  applyDraws(cacheRead("post-1237-draws-v2", 30 * 24 * 60 * 60 * 1000));

  /* 기본 파일이 1237회까지이므로, 이후 모든 회차를 받아 중간 공백을 막습니다. */
  setTimeout(async () => {
    try {
      const newerDraws = await getRows(
        "lotto_draws",
        "round,draw_date,numbers,bonus,total_sales,divisions",
        "round.asc",
        0,
        1000,
        false,
        "&round=gt.1237"
      );
      cacheWrite("post-1237-draws-v2", newerDraws.rows);
      applyDraws(newerDraws.rows);
    } catch (_) { console.info("Supabase 최신 당첨번호를 아직 불러오지 못했습니다."); }
  }, 1200);

  /* 무거운 데이터는 사용자가 해당 화면을 열었을 때 시작합니다. */
  document.addEventListener("click", (event) => {
    if (event.target.closest('.nav[data-view="stores"]')) window.loadWinningStores();
    if (event.target.closest("#refresh")) window.loadWinningStores(true);
    if (event.target.closest("#nearbyOpen, #nearbyLocate, #nearbyRefresh")) window.loadNearbyRetailers();
  }, true);

  /* 최신 회차는 한 원본의 일시 지연에도 멈추지 않도록 두 주소를 순서대로 확인합니다. */
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("#refresh");
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (button.disabled) return;

    button.disabled = true;
    button.textContent = "업데이트 중…";
    try {
      const sources = [
        "https://smok95.github.io/lotto/results/latest.json",
        "https://raw.githubusercontent.com/smok95/lotto/main/results/latest.json"
      ];
      let sourceData;
      let lastError;
      for (const source of sources) {
        try {
          const response = await fetch(`${source}?t=${Date.now()}`, { cache: "no-store" });
          if (!response.ok) throw new Error(`latest: ${response.status}`);
          const data = await response.json();
          if (!Number.isFinite(Number(data.draw_no)) || !Array.isArray(data.numbers) || data.numbers.length !== 6) throw new Error("invalid latest data");
          sourceData = data;
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!sourceData) throw lastError || new Error("latest unavailable");
      const knownLatestRound = Math.max(...draws.map((draw) => Number(draw.회차) || 0));
      // 외부 원본이 한 회차 늦게 갱신된 경우, 화면의 더 최신 결과를 과거 결과로 덮어쓰지 않습니다.
      if (Number(sourceData.draw_no) < knownLatestRound) {
        toast(`제 ${knownLatestRound}회 최신 정보입니다.`);
        return;
      }
      const latest = {
        회차: String(sourceData.draw_no), 추첨일: String(sourceData.date || "").slice(0, 10),
        보너스: String(sourceData.bonus_no), 총판매액: String(sourceData.total_sales_amount || "")
      };
      sourceData.numbers.forEach((number, index) => { latest[`번호${index + 1}`] = String(number); });
      (sourceData.divisions || []).forEach((division, index) => {
        const rank = index + 1;
        latest[`${rank}등당첨자수`] = String(division.winners || "");
        latest[`${rank}등1인당당첨금`] = String(division.prize || "");
      });
      localStorage.setItem("lucky645-latest-draw", JSON.stringify(latest));
      const index = draws.findIndex((draw) => String(draw.회차) === latest.회차);
      if (index < 0) draws.push(latest); else draws[index] = latest;
      draws.sort((a, b) => Number(a.회차) - Number(b.회차));
      home();
      if (document.querySelector(".view.active")?.id === "history") document.getElementById("search")?.dispatchEvent(new Event("input"));
      window.loadWinningStores(true);
      toast(`제 ${latest.회차}회 최신 정보입니다.`);
    } catch (_) {
      toast("최신 당첨번호를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      button.disabled = false;
      button.textContent = "↻ 업데이트";
    }
  }, true);

  /* 역대 회차 카드 1천여 개는 홈에서 DOM에 남겨 두지 않습니다. */
  setTimeout(() => {
    const list = document.getElementById("historyList");
    if (!list || list.dataset.lightened) return;
    const lighten = () => {
      if (!list.innerHTML) return;
      list.textContent = "";
    };
    list.dataset.lightened = "true";
    lighten();
    document.addEventListener("click", (event) => {
      const nav = event.target.closest(".nav");
      if (!nav) return;
      requestAnimationFrame(() => {
        if (nav.dataset.view === "history") {
          // 시작 당시의 목록이 아니라 최신 draws로 회차 목록을 다시 만듭니다.
          document.getElementById("search")?.dispatchEvent(new Event("input"));
        } else {
          lighten();
        }
      });
    }, true);
  }, 0);
})();
