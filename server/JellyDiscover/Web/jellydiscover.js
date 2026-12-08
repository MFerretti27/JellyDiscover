(function () {
    "use strict";

    const MODES = ["Title", "Genre", "Tag", "Actor", "Director", "Studio", "Collection", "Artist", "Album", "Language"];
    const PAGE_SIZE = 60;
    const MEDIA_SECTIONS = new Map([
        ["Movie", "Movies"], ["Series", "TV Shows"], ["Book", "Books"],
        ["MusicAlbum", "Albums"], ["Episode", "Episodes"], ["Season", "Seasons"],
        ["Audio", "Songs"], ["AudioBook", "Audiobooks"], ["MusicArtist", "Artists"],
        ["MusicVideo", "Music Videos"], ["Video", "Videos"], ["Photo", "Photos"],
        ["PhotoAlbum", "Photo Albums"], ["BoxSet", "Collections"], ["Playlist", "Playlists"],
        ["LiveTvChannel", "Live TV Channels"], ["LiveTvProgram", "Live TV Programs"]
    ]);

    function compareMediaTypes(first, second) {
        const types = [...MEDIA_SECTIONS.keys()];
        const rank = type => types.includes(type) ? types.indexOf(type) : types.length;
        return rank(first) - rank(second) || first.localeCompare(second);
    }

    function groupMedia(items) {
        const groups = new Map();
        for (const item of items) {
            if (!item || typeof item.Type !== "string" || !item.Type) {
                throw new Error("Jellyfin returned media without a type.");
            }
            if (!groups.has(item.Type)) groups.set(item.Type, []);
            groups.get(item.Type).push(item);
        }
        return [...groups].sort(([first], [second]) => compareMediaTypes(first, second))
            .map(([type, items]) => ({ type, label: MEDIA_SECTIONS.get(type) || type, items }));
    }

    function validatePage(data) {
        if (!data || !Array.isArray(data.Items) ||
            !Number.isInteger(data.TotalRecordCount) || data.TotalRecordCount < 0) {
            throw new Error("Jellyfin returned an unsupported search response.");
        }
        return data;
    }

    function splitValues(values, delimiter) {
        const groups = [];
        let group = [];
        for (const value of new Set(values)) {
            if (typeof value !== "string" || !value || value.includes(delimiter)) {
                throw new Error("A metadata value cannot be represented by Jellyfin's search API.");
            }
            if (group.length && encodeURIComponent([...group, value].join(delimiter)).length > 1500) {
                groups.push(group.join(delimiter));
                group = [];
            }
            group.push(value);
        }
        if (group.length) groups.push(group.join(delimiter));
        return groups;
    }

    function createRequest(client, fetcher, signal) {
        if (!client || typeof client.getCurrentUserId !== "function" ||
            typeof client.accessToken !== "function" || typeof client.getUrl !== "function") {
            throw new Error("JellyDiscover needs Jellyfin's signed-in web API client.");
        }
        const userId = client.getCurrentUserId();
        const token = client.accessToken();
        if (!userId || !token) {
            throw new Error("Sign in to Jellyfin before searching.");
        }
        return async (path, params) => {
            signal.throwIfAborted();
            if (client.getCurrentUserId() !== userId || client.accessToken() !== token) {
                throw new Error("Your Jellyfin session changed. Please search again.");
            }
            const response = await fetcher(client.getUrl(path, { ...params, UserId: userId }), {
                headers: { "X-Emby-Token": token },
                signal,
                credentials: "same-origin"
            });
            if (!response.ok) {
                const error = new Error(`Jellyfin search failed (HTTP ${response.status}).`);
                error.status = response.status;
                throw error;
            }
            const result = await response.json();
            signal.throwIfAborted();
            if (client.getCurrentUserId() !== userId || client.accessToken() !== token) {
                throw new Error("Your Jellyfin session changed. Please search again.");
            }
            return result;
        };
    }

    async function resolveFilters(request, mode, term, parentId) {
        if (!MODES.includes(mode)) throw new Error("Unknown media search filter.");
        if (!term.trim()) throw new Error("Enter a search term.");
        const scope = parentId ? { ParentId: parentId } : {};
        if (mode === "Title") return [{ SearchTerm: term.trim() }];
        if (mode === "Genre" || mode === "Tag") {
            const key = mode === "Genre" ? "Genres" : "Tags";
            const data = await request("Items/Filters", scope);
            if (!data || !Array.isArray(data[key]) || data[key].some(value => typeof value !== "string")) {
                throw new Error(`Jellyfin did not return supported ${mode.toLowerCase()} metadata.`);
            }
            const needle = term.trim().toLocaleLowerCase();
            return splitValues(data[key].filter(value => value.toLocaleLowerCase().includes(needle)), "|")
                .map(value => ({ [key]: value }));
        }
        if (mode === "Studio") {
            const needle = term.trim().toLocaleLowerCase();
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Studios", {
                    ...scope, SearchTerm: term.trim(), StartIndex: startIndex,
                    Limit: 100, EnableImages: false
                }));
                for (const studio of data.Items) {
                    if (!studio || typeof studio.Id !== "string" || !studio.Id || typeof studio.Name !== "string") {
                        throw new Error("Jellyfin returned unsupported studio metadata.");
                    }
                    if (studio.Name.toLocaleLowerCase().includes(needle)) ids.push(studio.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin studio pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ StudioIds: value }));
        }
        if (mode === "Collection") {
            const needle = term.trim().toLocaleLowerCase();
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Items", {
                    ...scope, IncludeItemTypes: "BoxSet", SearchTerm: term.trim(),
                    StartIndex: startIndex, Limit: 100, Recursive: true,
                    Fields: "BasicSyncInfo", EnableImages: false
                }));
                for (const collection of data.Items) {
                    if (!collection || typeof collection.Id !== "string" || !collection.Id || typeof collection.Name !== "string") {
                        throw new Error("Jellyfin returned unsupported collection metadata.");
                    }
                    if (collection.Name.toLocaleLowerCase().includes(needle)) ids.push(collection.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin collection pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ ParentId: value }));
        }
        if (mode === "Artist") {
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Artists", {
                    ...scope, SearchTerm: term.trim(), StartIndex: startIndex,
                    Limit: 100, EnableImages: false
                }));
                for (const artist of data.Items) {
                    if (!artist || typeof artist.Id !== "string" || !artist.Id) {
                        throw new Error("Jellyfin returned an artist without an ID.");
                    }
                    ids.push(artist.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin artist pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ ArtistIds: value }));
        }
        if (mode === "Album") {
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Items", {
                    ...scope, IncludeItemTypes: "MusicAlbum", SearchTerm: term.trim(),
                    StartIndex: startIndex, Limit: 100, Recursive: true,
                    EnableImages: false
                }));
                for (const album of data.Items) {
                    if (!album || typeof album.Id !== "string" || !album.Id) {
                        throw new Error("Jellyfin returned an album without an ID.");
                    }
                    ids.push(album.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin album pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ AlbumIds: value }));
        }
        if (mode === "Language") {
            const needle = term.trim().toLocaleLowerCase();
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Items", {
                    ...scope, SearchTerm: term.trim(), StartIndex: startIndex,
                    Limit: 100, Recursive: true, Fields: "MediaSources,MediaStreams"
                }));
                for (const item of data.Items) {
                    if (!item || typeof item.Id !== "string" || !item.Id) {
                        throw new Error("Jellyfin returned unsupported language metadata.");
                    }
                    const languages = new Set();
                    for (const source of item.MediaSources || []) {
                        for (const stream of source.MediaStreams || []) {
                            if (stream && typeof stream.Language === "string" && stream.Language) {
                                languages.add(stream.Language);
                            }
                        }
                    }
                    for (const stream of item.MediaStreams || []) {
                        if (stream && typeof stream.Language === "string" && stream.Language) languages.add(stream.Language);
                    }
                    if ([...languages].some(language => language.toLocaleLowerCase().includes(needle))) ids.push(item.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin language pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ Ids: value }));
        }
        const personTypes = mode === "Actor" ? "Actor,GuestStar" : "Director";
        const ids = [];
        let startIndex = 0;
        while (true) {
            const data = validatePage(await request("Persons", {
                ...scope, SearchTerm: term.trim(), PersonTypes: personTypes,
                StartIndex: startIndex, Limit: 100, EnableImages: false
            }));
            for (const person of data.Items) {
                if (!person || typeof person.Id !== "string" || !person.Id) {
                    throw new Error("Jellyfin returned a person without an ID.");
                }
                ids.push(person.Id);
            }
            startIndex += data.Items.length;
            if (startIndex >= data.TotalRecordCount) break;
            if (!data.Items.length) throw new Error("Jellyfin person pagination stopped before completion.");
        }
        // Apply the credit role again on media: a director may also have acting credits.
        return splitValues(ids, ",").map(value => ({ PersonIds: value, PersonTypes: personTypes }));
    }

    function validateSettings(settings) {
        const modes = settings && settings.VisibleFilters;
        if (!Array.isArray(modes) || modes.some(mode => !MODES.includes(mode)) ||
            new Set(modes).size !== modes.length) {
            throw new Error("JellyDiscover returned unsupported filter settings.");
        }
        return [...modes];
    }

    function selectionBehavior(settings) {
        const allowMultiple = settings.AllowMultipleSelection ?? true;
        const matchMode = settings.MatchMode ?? "OR";
        const defaultSelection = settings.DefaultSelection ?? "Title";
        if (typeof allowMultiple !== "boolean" || !["OR", "AND"].includes(matchMode) ||
            !MODES.includes(defaultSelection)) {
            throw new Error("JellyDiscover returned unsupported selection behavior.");
        }
        return { allowMultiple, matchMode, defaultSelection };
    }

    function initialSelection(modes, defaultSelection) {
        return modes.includes(defaultSelection) ? defaultSelection : modes[0];
    }

    async function loadSettings(request) {
        try {
            const settings = await request("JellyDiscover/Settings", {});
            const modes = validateSettings(settings);
            return { modes, ...selectionBehavior(settings), notice: "" };
        } catch (error) {
            if (error.status !== 404) throw error;
            return {
                modes: [...MODES],
                allowMultiple: true,
                matchMode: "OR",
                defaultSelection: "Title",
                notice: "Server settings plugin is not installed (HTTP 404). Using default buttons."
            };
        }
    }

    async function resolveSelectionGroups(request, modes, term, parentId, order = MODES) {
        if (!modes.length) throw new Error("Select at least one media search filter.");
        if (modes.some(mode => !MODES.includes(mode))) throw new Error("Unknown media search filter.");
        const filters = [];
        let metadata;
        const sharedRequest = (path, params) => {
            if (path === "Items/Filters") {
                if (!metadata) metadata = request(path, params);
                return metadata;
            }
            return request(path, params);
        };
        for (const mode of order.filter(mode => modes.includes(mode))) {
            filters.push(await resolveFilters(sharedRequest, mode, term, parentId));
        }
        return filters;
    }

    async function resolveSelections(request, modes, term, parentId, order = MODES) {
        return (await resolveSelectionGroups(request, modes, term, parentId, order)).flat();
    }

    class MovieSearch {
        constructor(request, filters, parentId) {
            this.request = request;
            this.filters = filters;
            this.parentId = parentId;
            this.groupIndex = 0;
            this.startIndex = 0;
            this.seen = new Set();
        }

        get hasMore() {
            return this.groupIndex < this.filters.length;
        }

        async next() {
            const movies = [];
            while (this.hasMore && movies.length < PAGE_SIZE) {
                const filter = this.filters[this.groupIndex];
                const data = validatePage(await this.request("Items", {
                    ...(this.parentId ? { ParentId: this.parentId } : {}),
                    ...filter,
                    ...(filter.PersonIds ? { Fields: "People" } : {}),
                    ExcludeItemTypes: "Folder,CollectionFolder,UserRootFolder,UserView,Person,Genre,MusicGenre,Studio",
                    Recursive: true,
                    SortBy: "SortName", SortOrder: "Ascending",
                    StartIndex: this.startIndex, Limit: PAGE_SIZE - movies.length,
                    EnableTotalRecordCount: true, EnableImages: true,
                    ImageTypeLimit: 1, EnableImageTypes: "Primary"
                }));
                for (const movie of data.Items) {
                    if (!movie || typeof movie.Type !== "string" || !movie.Type || typeof movie.Id !== "string" ||
                        !movie.Id || typeof movie.Name !== "string") {
                        throw new Error("Jellyfin returned an unsupported media result.");
                    }
                    if (filter.PersonIds) {
                        if (!Array.isArray(movie.People)) {
                            throw new Error("Jellyfin did not return media credits for role verification.");
                        }
                        const ids = new Set(filter.PersonIds.split(",").map(id => id.replaceAll("-", "").toLowerCase()));
                        const roles = filter.PersonTypes.split(",");
                        // Some server versions ignore PersonTypes when filtering by PersonIds.
                        if (!movie.People.some(person => typeof person.Id === "string" &&
                            ids.has(person.Id.replaceAll("-", "").toLowerCase()) && roles.includes(person.Type))) {
                            continue;
                        }
                    }
                    if (!this.seen.has(movie.Id)) {
                        this.seen.add(movie.Id);
                        movies.push(movie);
                    }
                }
                this.startIndex += data.Items.length;
                if (this.startIndex >= data.TotalRecordCount) {
                    this.groupIndex++;
                    this.startIndex = 0;
                } else if (!data.Items.length) {
                    throw new Error("Jellyfin media pagination stopped before completion.");
                }
            }
            return movies;
        }
    }

    class AndMovieSearch {
        constructor(request, groups, parentId) {
            this.searches = groups.map(filters => new MovieSearch(request, filters, parentId));
            this.done = !groups.length || groups.some(filters => !filters.length);
            this.matches = undefined;
        }

        get hasMore() {
            return !this.done;
        }

        async next() {
            if (this.done) return [];
            // Each field can have several OR groups. Intersect their complete, role-verified
            // media sets instead of combining parameters (which mispairs actors/directors).
            if (!this.matches) {
                let intersection;
                for (const search of this.searches.slice(1)) {
                    const ids = new Set();
                    while (search.hasMore) {
                        for (const movie of await search.next()) ids.add(movie.Id);
                    }
                    intersection = intersection === undefined
                        ? ids : new Set([...intersection].filter(id => ids.has(id)));
                    if (!intersection.size) {
                        this.done = true;
                        return [];
                    }
                }
                this.matches = intersection;
            }
            const first = this.searches[0];
            const movies = [];
            // Keep a buffer because a source page can contain more than the remaining
            // result slots after nonmatching movies have been skipped.
            while (movies.length < PAGE_SIZE) {
                if (!this.buffer?.length) {
                    if (!first.hasMore) break;
                    this.buffer = (await first.next()).filter(movie => !this.matches || this.matches.has(movie.Id));
                }
                movies.push(...this.buffer.splice(0, PAGE_SIZE - movies.length));
            }
            this.done = !first.hasMore && !this.buffer?.length;
            return movies;
        }
    }

    const core = { MODES, resolveFilters, resolveSelections, resolveSelectionGroups, MovieSearch, AndMovieSearch, createRequest, splitValues, validateSettings, loadSettings, selectionBehavior, initialSelection, groupMedia };
    if (typeof module === "object" && module.exports) {
        module.exports = core;
        return;
    }

    if (window.JellyDiscover) return;

    const style = document.createElement("style");
    style.textContent = `
        .jd-native { display: none !important; }
        .jd-controls { max-width: 60em; margin: .9em auto 0; }
        .jd-buttons { display: flex; flex-wrap: wrap; justify-content: center; gap: .5em; }
        .jd-filter { border: 1px solid currentColor; border-radius: 1.5em; padding: .5em 1em;
            color: inherit; background: transparent; cursor: pointer; font: inherit; }
        .jd-filter[aria-pressed="true"] { background: #006f91; color: white; border-color: #006f91; }
        .jd-filter:focus-visible, .jd-card:focus-visible { outline: 3px solid #00a4dc; outline-offset: 3px; }
        .jd-help { font-size: .9em; margin: .8em 0; text-align: center; }
        .jd-results { padding-top: 1em; padding-bottom: 5em; }
        .jd-media-section { margin-top: 1.5em; }
        .jd-section-title { text-align: left; margin: 0 0 .8em; }
        .jd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(135px, 1fr)); gap: 1.2em; }
        .jd-card { color: inherit; text-decoration: none; min-width: 0; }
        .jd-poster { width: 100%; aspect-ratio: 2 / 3; object-fit: cover; border-radius: .4em; }
        .jd-placeholder { display: flex; align-items: center; justify-content: center; background: #333;
            text-align: center; box-sizing: border-box; padding: 1em; }
        .jd-title { display: block; margin-top: .5em; overflow-wrap: anywhere; }
        .jd-more { margin-top: 1.5em; }
    `;
    document.head.append(style);

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function currentScope() {
        const route = new URL(window.location.href);
        const hashQuery = route.hash.indexOf("?");
        const params = hashQuery < 0 ? route.searchParams : new URLSearchParams(route.hash.slice(hashQuery + 1));
        return params.get("parentId") || undefined;
    }

    let active;
    let disabled = false;

    function mount(page, input, fields) {
        const controls = element("div", "jd-controls");
        const buttons = element("div", "jd-buttons");
        buttons.setAttribute("role", "group");
        buttons.setAttribute("aria-label", "Search media by");
        const settingsNotice = element("p", "jd-help");
        const retrySettings = element("button", "jd-filter", "Retry loading settings");
        retrySettings.type = "button";
        retrySettings.hidden = true;
        controls.append(buttons, settingsNotice, retrySettings);
        fields.append(controls);

        const results = element("section", "jd-results padded-left padded-right");
        results.setAttribute("aria-label", "JellyDiscover media results");
        const status = element("p", "jd-help");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        const groups = element("div", "jd-groups");
        const sections = new Map();
        const more = element("button", "jd-more emby-button raised", "Load more media");
        more.type = "button";
        more.hidden = true;
        results.append(status, groups, more);
        fields.after(results);

        let visibleModes = [];
        let allowMultiple = true;
        const idleMessage = () => allowMultiple ? "Select one or more filters." : "Choose one filter to search media.";
        let matchMode = "OR";
        let settingsReady = false;
        const settingsController = new AbortController();
        const selectedModes = new Set();
        const modeLabel = () => visibleModes.filter(mode => selectedModes.has(mode)).join(matchMode === "AND" ? " and " : " or ").toLowerCase();
        let timer;
        let controller;
        let search;
        let generation = 0;
        let displayed = 0;
        let lastValue = input.value;
        let lastScope = currentScope();
        const hidden = new Set();

        function hideNative() {
            if (!settingsReady || !visibleModes.length) return;
            for (const child of fields.parentElement.children) {
                if (child !== fields && child !== results && !hidden.has(child)) {
                    child.classList.add("jd-native");
                    hidden.add(child);
                }
            }
        }

        function showMovie(movie, client) {
            const params = new URLSearchParams({ id: movie.Id, serverId: client.serverId() });
            const card = element("a", "jd-card");
            card.href = `#/details?${params}`;
            const caption = `${movie.Name}${movie.ProductionYear ? ` (${movie.ProductionYear})` : ""}`;
            if (movie.ImageTags && movie.ImageTags.Primary) {
                const image = element("img", "jd-poster");
                image.src = client.getUrl(`Items/${encodeURIComponent(movie.Id)}/Images/Primary`, {
                    MaxWidth: 300, Quality: 90, Tag: movie.ImageTags.Primary
                });
                image.alt = "";
                image.loading = "lazy";
                image.addEventListener("error", () => {
                    image.replaceWith(element("div", "jd-poster jd-placeholder", movie.Name));
                }, { once: true });
                card.append(image);
            } else {
                card.append(element("div", "jd-poster jd-placeholder", movie.Name));
            }
            card.append(element("span", "jd-title", caption));
            return card;
        }

        function clearResults() {
            groups.replaceChildren();
            sections.clear();
        }

        function appendMedia(items, client) {
            for (const group of groupMedia(items)) {
                let section = sections.get(group.type);
                if (!section) {
                    const container = element("section", "jd-media-section");
                    container.dataset.mediaType = group.type;
                    container.setAttribute("aria-label", group.label);
                    const heading = element("h2", "jd-section-title", group.label);
                    const grid = element("div", "jd-grid");
                    container.append(heading, grid);
                    const next = [...groups.children].find(child =>
                        compareMediaTypes(group.type, child.dataset.mediaType) < 0);
                    groups.insertBefore(container, next || null);
                    section = { grid };
                    sections.set(group.type, section);
                }
                section.grid.append(...group.items.map(item => showMovie(item, client)));
            }
        }

        async function loadMore(id, client, append) {
            more.disabled = true;
            results.setAttribute("aria-busy", "true");
            status.textContent = "Searching media...";
            try {
                const movies = await search.next();
                if (id !== generation) return;
                if (!append) clearResults();
                appendMedia(movies, client);
                displayed += movies.length;
                status.textContent = displayed
                    ? `${displayed} media item${displayed === 1 ? "" : "s"} shown for ${modeLabel()} "${input.value.trim()}".`
                    : `No media found for ${modeLabel()} "${input.value.trim()}".`;
                more.hidden = !search.hasMore;
            } catch (error) {
                if (id !== generation || error.name === "AbortError") return;
                status.textContent = `JellyDiscover: ${error.message} Change the search or choose a filter to retry.`;
                console.error("[JellyDiscover] Media search failed.", error);
                // A failed page may already have advanced its cursor; retry from a new search.
                more.hidden = true;
            } finally {
                if (id === generation) {
                    more.disabled = false;
                    results.setAttribute("aria-busy", "false");
                }
            }
        }

        async function run(id) {
            controller = new AbortController();
            const term = input.value.trim();
            if (!settingsReady || !visibleModes.length) {
                status.textContent = settingsReady ? "" : "Load server settings before searching.";
                results.setAttribute("aria-busy", "false");
                return;
            }
            if (!selectedModes.size) {
                status.textContent = term ? "" : idleMessage();
                results.setAttribute("aria-busy", "false");
                return;
            }
            if (!term) {
                status.textContent = idleMessage();
                results.setAttribute("aria-busy", "false");
                return;
            }
            try {
                const client = window.ApiClient;
                if (!client || typeof client.serverId !== "function") {
                    throw new Error("This web client does not expose Jellyfin's API client.");
                }
                const request = createRequest(client, window.fetch.bind(window), controller.signal);
                const groups = await resolveSelectionGroups(request, [...selectedModes], term, currentScope(), visibleModes);
                if (id !== generation) return;
                search = matchMode === "AND" && groups.length > 1
                    ? new AndMovieSearch(request, groups, currentScope())
                    : new MovieSearch(request, groups.flat(), currentScope());
                await loadMore(id, client, false);
            } catch (error) {
                if (id !== generation || error.name === "AbortError") return;
                results.setAttribute("aria-busy", "false");
                status.textContent = `JellyDiscover: ${error.message} Change the search or choose a filter to retry.`;
                console.error("[JellyDiscover] Search setup failed.", error);
            }
        }

        function schedule(immediate = false) {
            if (!settingsReady || !visibleModes.length) return;
            clearTimeout(timer);
            if (controller) controller.abort();
            generation++;
            const id = generation;
            search = undefined;
            displayed = 0;
            clearResults();
            more.hidden = true;
            results.setAttribute("aria-busy", "true");
            status.textContent = input.value.trim() ? "Searching media..." : idleMessage();
            timer = setTimeout(() => run(id), immediate ? 0 : 350);
        }

        async function initializeSettings() {
            retrySettings.hidden = true;
            settingsNotice.textContent = "Loading server settings...";
            try {
                const request = createRequest(window.ApiClient, window.fetch.bind(window), settingsController.signal);
                const settings = await loadSettings(request);
                if (settingsController.signal.aborted) return;
                visibleModes = settings.modes;
                allowMultiple = settings.allowMultiple;
                matchMode = settings.matchMode;
                selectedModes.clear();
                if (visibleModes.length) {
                    selectedModes.add(initialSelection(visibleModes, settings.defaultSelection));
                }
                buttons.replaceChildren();
                for (const name of visibleModes) {
                    const button = element("button", "jd-filter", name);
                    button.type = "button";
                    button.setAttribute("aria-pressed", String(selectedModes.has(name)));
                    button.addEventListener("click", () => {
                        if (!allowMultiple) {
                            selectedModes.clear();
                            selectedModes.add(name);
                        } else if (selectedModes.has(name)) selectedModes.delete(name);
                        else selectedModes.add(name);
                        for (const other of buttons.children) {
                            other.setAttribute("aria-pressed", String(selectedModes.has(other.textContent)));
                        }
                        schedule(true);
                    });
                    buttons.append(button);
                }
                settingsReady = true;
                settingsNotice.textContent = settings.notice;
                if (settings.notice) console.warn("[JellyDiscover]", settings.notice);
                controls.hidden = !visibleModes.length;
                results.hidden = !visibleModes.length;
                if (!visibleModes.length) status.textContent = "";
                hideNative();
                schedule(true);
            } catch (error) {
                if (error.name === "AbortError") return;
                settingsNotice.textContent = `JellyDiscover: ${error.message} Native search remains available.`;
                retrySettings.hidden = false;
                console.error("[JellyDiscover] Settings load failed.", error);
            }
        }
        retrySettings.addEventListener("click", initializeSettings);

        const onInput = event => {
            lastValue = input.value;
            if (!event.isComposing) {
                schedule();
            } else {
                clearTimeout(timer);
                if (controller) controller.abort();
                generation++;
                search = undefined;
                clearResults();
                more.hidden = true;
                status.textContent = "";
                results.setAttribute("aria-busy", "false");
            }
        };
        const onCompositionEnd = () => schedule();
        const onKey = event => {
            if (event.key === "Enter" && !event.isComposing) {
                event.preventDefault();
                schedule(true);
            }
        };
        input.addEventListener("input", onInput);
        input.addEventListener("compositionend", onCompositionEnd);
        input.addEventListener("keydown", onKey);
        more.addEventListener("click", () => {
            if (search && !more.disabled) loadMore(generation, window.ApiClient, true);
        });

        initializeSettings();
        return {
            page, input, fields, controls,
            sync() {
                hideNative();
                const scope = currentScope();
                // Also handle Jellyfin's on-screen keyboard and history-driven input updates.
                if (lastValue !== input.value || lastScope !== scope) {
                    lastValue = input.value;
                    lastScope = scope;
                    schedule();
                }
            },
            destroy() {
                generation++;
                clearTimeout(timer);
                settingsController.abort();
                if (controller) controller.abort();
                input.removeEventListener("input", onInput);
                input.removeEventListener("compositionend", onCompositionEnd);
                input.removeEventListener("keydown", onKey);
                controls.remove();
                results.remove();
                for (const child of hidden) child.classList.remove("jd-native");
            }
        };
    }

    let pending = false;
    function refresh() {
        pending = false;
        if (disabled) return;
        const page = document.querySelector('#searchPage:not(.hide):not([hidden])');
        const input = page && page.querySelector("#searchTextInput, .searchfields-txtSearch");
        const fields = input && input.closest(".searchFields");
        if (active && (active.page !== page || active.input !== input ||
            active.fields !== fields || !active.controls.isConnected)) {
            active.destroy();
            active = undefined;
        }
        if (!active && input && fields) active = mount(page, input, fields);
        if (active) active.sync();
    }

    function queueRefresh() {
        if (!pending && !disabled) {
            pending = true;
            requestAnimationFrame(refresh);
        }
    }

    const observer = new MutationObserver(records => {
        // Ignore our own status/cards updates, avoiding a mutation/search feedback loop.
        if (records.some(record => !record.target.closest?.(".jd-results, .jd-controls"))) queueRefresh();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener("hashchange", queueRefresh);
    window.addEventListener("popstate", queueRefresh);
    document.addEventListener("viewshow", queueRefresh);
    window.JellyDiscover = {
        version: "1.1.0",
        disable() {
            disabled = true;
            observer.disconnect();
            window.removeEventListener("hashchange", queueRefresh);
            window.removeEventListener("popstate", queueRefresh);
            document.removeEventListener("viewshow", queueRefresh);
            if (active) active.destroy();
            style.remove();
            delete window.JellyDiscover;
        }
    };
    queueRefresh();
})();
