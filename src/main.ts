// Types
interface ListResponse {
  allDubs: DubStatus[];
  accessToken: string;
}

interface DubStatus {
  anilistId: number;
  hasDub: boolean;
  isReleasing: boolean;
  dubbedEpisodes: number;
  totalEpisodes: number;
  nextAir: string | null;
  Sequels: { sequelId: number }[];
}

// Constants
declare const __ANIDUB_API_URL__: string;
const API_URL = `${__ANIDUB_API_URL__}/dubs`;

let cachedDubList: ListResponse | null = null;
let currentPage: string | null = null;
let listObserver: MutationObserver | null = null;

// ----------------------
// Utility Functions
// ----------------------

const waitForElement = (selector: string): Promise<HTMLElement> =>
  new Promise((resolve) => {
    const interval = setInterval(() => {
      const element = document.querySelector(selector);
      if (element) {
        clearInterval(interval);
        resolve(element as HTMLElement);
      }
    }, 100);
  });

const formatDateCountdown = (date: Date): string => {
  const diff = date.getTime() - Date.now();
  if (diff <= 0) return "Now";

  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const minutes = Math.floor((diff % 3600000) / 60000);

  return `${days ? `${days}d ` : ""}${hours ? `${hours}h ` : ""}${
    minutes ? `${minutes}m` : ""
  }`.trim();
};

const createElementWithClasses = (
  tag: string,
  classes: string[],
  text?: string,
): HTMLElement => {
  const el = document.createElement(tag);
  el.classList.add(...classes);
  if (text) el.textContent = text;
  return el;
};

const getAuthToken = async (): Promise<string | null> => {
  try {
    const result = await chrome.storage.local.get("anidub_nonce");
    return result.anidub_nonce ?? null;
  } catch (err) {
    alert(
      "Failed to access localStorage. Please reload the page or extension.",
    );
    console.warn("Error getting auth token:", err);
    return null;
  }
};

// ----------------------
// API Functions
// ----------------------

const fetchDubList = async (): Promise<ListResponse | null> => {
  const token = await getAuthToken();
  if (!token) {
    alert("Login required. Missing token.");
    return null;
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "FETCH_DUB_LIST",
    });

    if ("error" in response) {
      console.warn("Failed to fetch dub list:", response.error);
      return null;
    }

    const data = response as ListResponse;
    chrome.storage.local.set({ anilistToken: data.accessToken });
    return data;
  } catch (err) {
    console.warn("Error fetching dub list:", err);
    return null;
  }
};

const fetchDubStatusById = async (id: string): Promise<DubStatus | null> => {
  const token = await getAuthToken();
  if (!token) return null;

  try {
    const response = await chrome.runtime.sendMessage({
      type: "FETCH_DUB_STATUS",
      payload: { id },
    });

    if ("error" in response) {
      console.warn("Failed to fetch dub status:", response.error);
      return null;
    }

    return response as DubStatus;
  } catch (err) {
    console.warn("Error fetching dub status:", err);
    return null;
  }
};

// ----------------------
// Page Handlers
// ----------------------

const handleAnimePage = async () => {
  const sidebar = await waitForElement("div.sidebar > div.data");
  sidebar.querySelector(".airing-countdown")?.remove();

  const id = window.location.pathname.split("/")[2];
  const statusIndex = [...sidebar.children].findIndex(
    (child) =>
      child.children.length === 2 && child.children[0].textContent === "Status",
  );

  if (!id || statusIndex === -1) return;

  const dub =
    cachedDubList?.allDubs.find((d) => d.anilistId === +id) ||
    (await fetchDubStatusById(id));
  if (!dub) return;

  const dataAttr = sidebar.children[statusIndex].attributes[0];
  const wrapper = createElementWithClasses("div", [
    "data-set",
    "airing-countdown",
  ]);
  const label = createElementWithClasses("div", ["type"], "Dub Status");
  const value = createElementWithClasses("div", ["value"]);

  [wrapper, label, value].forEach((el) =>
    el.setAttribute(dataAttr.name, dataAttr.value),
  );

  if (!dub.hasDub) value.textContent = "Not available";
  else if (dub.isReleasing && dub.nextAir) {
    value.textContent = `Ep ${dub.dubbedEpisodes + 1}: ${formatDateCountdown(
      new Date(dub.nextAir),
    )}`;
  } else {
    value.textContent = "Finished";
  }

  wrapper.append(label, value);
  sidebar.insertBefore(wrapper, sidebar.children[statusIndex + 1]);
};

// Decorates whatever lists are rendered right now. Idempotent, so it can run on every mutation.
const decorateLists = () => {
  const lists = document.querySelectorAll<HTMLElement>(
    "div.medialist div.lists > *",
  );
  for (const list of lists) {
    const title = list.children[0]?.textContent;
    if (title === "Planning") {
      insertHeader(list, "dub-status", "Dub Status");
      addDubStatusToAnimeList(list);
    } else if (title === "Completed") {
      insertHeader(list, "sequel-status", "Sequel Status");
      addSequelStatusToCompletedList(list);
    }
  }
};

const handleAnimelistPage = async () => {
  const page = currentPage;
  console.log("AniDub: fetching dub list");
  const dubList = await fetchDubList();
  if (!dubList) return;
  if (page !== currentPage) {
    console.log(`AniDub: page changed during fetch (${page} -> ${currentPage})`);
    return;
  }
  cachedDubList = dubList;
  console.log(`AniDub: dub list loaded (${dubList.allDubs.length} entries)`);

  // Watch body, not individual lists or div.page-content: AniList renders lists late,
  // swaps them on filter/sort/tab changes, and can replace page-content itself.
  let scheduled = false;
  listObserver = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      decorateLists();
    });
  });
  listObserver.observe(document.body, {
    childList: true,
    subtree: true,
  });
  decorateLists();
  console.log(
    "AniDub: lists found:",
    [...document.querySelectorAll("div.medialist div.lists > *")].map(
      (l) => l.children[0]?.textContent,
    ),
  );
};

const insertHeader = (list: HTMLElement, className: string, label: string) => {
  const headerRow = list.children[1]?.children[0];
  if (!headerRow || headerRow.querySelector(`.${className}`)) return;
  const header = createElementWithClasses("div", [className], label);
  headerRow.insertBefore(header, headerRow.children[2]);
};

// ----------------------
// Content Modifiers
// ----------------------

const addDubStatusToAnimeList = async (list: HTMLElement) => {
  const items = list.querySelectorAll("div.entry.row");
  for (const item of items) {
    const title = item.children[1];
    const id = title.children[0]?.getAttribute("href")?.split("/")[2];
    if (!id || item.querySelector(".dub-status")) continue;

    const statusSpan = item.querySelector("div.release-status");
    if (statusSpan?.classList.contains("NOT_YET_RELEASED")) continue;

    const dub = cachedDubList!.allDubs.find((d) => d.anilistId === +id) ?? {
      anilistId: +id,
      hasDub: false,
      isReleasing: false,
      dubbedEpisodes: 0,
      totalEpisodes: 0,
      nextAir: null,
      Sequels: [],
    };

    const statusEl = createElementWithClasses("div", ["dub-status"]);
    if (!dub.hasDub) {
      statusEl.textContent = "";
      statusEl.classList.add("no-dub");
    } else if (dub.isReleasing && dub.nextAir) {
      statusEl.textContent = `Ep ${
        dub.dubbedEpisodes + 1
      }: ${formatDateCountdown(new Date(dub.nextAir))}`;
      statusEl.classList.add("airing");
    } else {
      statusEl.textContent = "Finished";
      statusEl.classList.add("finished");
    }

    title.insertAdjacentElement("afterend", statusEl);
  }
};

const addSequelStatusToCompletedList = async (list: HTMLElement) => {
  const items = list.querySelectorAll("div.entry.row");

  for (const item of items) {
    const title = item.children[1];
    const id = title.children[0]?.getAttribute("href")?.split("/")[2];
    if (!id || item.querySelector(".sequel-status")) continue;

    const dub = cachedDubList!.allDubs.find((d) => d.anilistId === +id);
    const statusEl = createElementWithClasses("div", ["sequel-status"]);

    if (dub?.Sequels?.length) {
      const missingSequels = dub.Sequels.filter(
        (seq) =>
          cachedDubList?.allDubs.find((d) => d.anilistId === seq.sequelId) ===
          undefined,
      );

      if (missingSequels.length > 0) {
        statusEl.textContent = "Sequel Available";
        statusEl.classList.add("sequel-available");
      }
    }

    title.insertAdjacentElement("afterend", statusEl);
  }
};

// ----------------------
// Page Routing
// ----------------------

const processPageChange = () => {
  const newPage = window.location.pathname;
  if (newPage === currentPage) return;
  currentPage = newPage;
  console.log("AniDub: page", newPage);
  listObserver?.disconnect();
  listObserver = null;

  if (/user\/.+\/animelist/.test(newPage)) handleAnimelistPage();
  else if (/anime\/.+\/.+/.test(newPage)) handleAnimePage();
};

// ----------------------
// Init
// ----------------------

processPageChange();
new MutationObserver(processPageChange).observe(document.body, {
  childList: true,
  subtree: true,
});
