"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { MODES, resolveFilters, resolveSelections, resolveSelectionGroups, MovieSearch, AndMovieSearch, createRequest, splitValues, validateSettings, loadSettings, selectionBehavior, initialSelection, groupMedia } = require("../web/jellydiscover.js");

const movie = id => ({ Id: String(id), Name: `Movie ${id}`, Type: "Movie" });
const page = (items, total = items.length) => ({ Items: items, TotalRecordCount: total });

test("media sections group by type in stable order and preserve item order", () => {
    const items = ["Episode", "Book", "Movie", "MusicAlbum", "Series", "Movie", "Photo", "AudioBook"]
        .map((Type, index) => ({ Id: String(index), Type }));
    const groups = groupMedia(items);
    assert.deepEqual(groups.map(group => group.label),
        ["Movies", "TV Shows", "Books", "Albums", "Episodes", "Audiobooks", "Photos"]);
    assert.deepEqual(groups[0].items, [items[2], items[5]]);
    assert.equal(groups.flatMap(group => group.items).length, items.length);
    assert.deepEqual(groupMedia([]), []);
    assert.deepEqual(groupMedia([{ Type: "NewMediaType", Id: "new" }]),
        [{ type: "NewMediaType", label: "NewMediaType", items: [{ Type: "NewMediaType", Id: "new" }] }]);
    assert.throws(() => groupMedia([{}]), /without a type/);
});

test("server settings preserve order, support hidden/all-hidden filters and reject malformed settings", () => {
    const settings = { VisibleFilters: ["Director", "Tag", "Title"] };
    const modes = validateSettings(settings);
    assert.deepEqual(modes, ["Director", "Tag", "Title"]);
    modes.pop();
    assert.equal(settings.VisibleFilters.length, 3);
    assert.deepEqual(validateSettings({ VisibleFilters: [] }), []);
    for (const invalid of [null, {}, { VisibleFilters: ["Title", "Title"] }, { VisibleFilters: ["Bad"] }]) {
        assert.throws(() => validateSettings(invalid), /unsupported filter settings/);
    }
});

test("settings use authenticated endpoint; only a missing companion plugin uses explicit default notice", async () => {
    assert.deepEqual(await loadSettings(async (path, params) => {
        assert.equal(path, "JellyDiscover/Settings");
        assert.deepEqual(params, {});
        return { VisibleFilters: ["Actor", "Genre"] };
    }), { modes: ["Actor", "Genre"], allowMultiple: true, matchMode: "OR", defaultSelection: "Title", notice: "" });
    const missing = await loadSettings(async () => { throw Object.assign(new Error("missing"), { status: 404 }); });
    assert.deepEqual(missing.modes, MODES);
    assert.match(missing.notice, /HTTP 404/);
    for (const status of [401, 403, 500]) {
        await assert.rejects(loadSettings(async () => { throw Object.assign(new Error(`HTTP ${status}`), { status }); }),
            new RegExp(`HTTP ${status}`));
    }
    await assert.rejects(loadSettings(async () => ({})), /unsupported/);
});

test("selection behavior defaults preserve old settings and validates explicit options", () => {
    assert.deepEqual(selectionBehavior({}), { allowMultiple: true, matchMode: "OR", defaultSelection: "Title" });
    assert.deepEqual(selectionBehavior({ AllowMultipleSelection: false, MatchMode: "AND" }),
        { allowMultiple: false, matchMode: "AND", defaultSelection: "Title" });
    assert.throws(() => selectionBehavior({ AllowMultipleSelection: "yes" }), /unsupported/);
    assert.throws(() => selectionBehavior({ MatchMode: "XOR" }), /unsupported/);
});

test("Studio, Collection, Artist, Album and Language resolve to filtered media", async () => {
    const studio = await resolveFilters(async (path, params) => {
        assert.equal(path, "Studios");
        assert.equal(params.SearchTerm, "umb");
        return page([{ Id: "studio-1", Name: "Columbia Pictures" }]);
    }, "Studio", "umb");
    assert.deepEqual(studio, [{ StudioIds: "studio-1" }]);

    const collection = await resolveFilters(async (path, params) => {
        assert.equal(path, "Items");
        assert.equal(params.IncludeItemTypes, "BoxSet");
        return page([{ Id: "collection-1", Name: "Marvel Collection" }]);
    }, "Collection", "marvel");
    assert.deepEqual(collection, [{ ParentId: "collection-1" }]);

    const artist = await resolveFilters(async (path, params) => {
        assert.equal(path, "Artists");
        assert.equal(params.SearchTerm, "bow");
        return page([{ Id: "artist-1", Name: "David Bowie" }]);
    }, "Artist", "bow");
    assert.deepEqual(artist, [{ ArtistIds: "artist-1" }]);

    const album = await resolveFilters(async (path, params) => {
        assert.equal(path, "Items");
        assert.equal(params.IncludeItemTypes, "MusicAlbum");
        return page([{ Id: "album-1", Name: "Heroes" }]);
    }, "Album", "hero");
    assert.deepEqual(album, [{ AlbumIds: "album-1" }]);

    const language = await resolveFilters(async (path, params) => {
        assert.equal(path, "Items");
        assert.ok(params.Fields.includes("MediaStreams"));
        return page([{ Id: "media-1", MediaSources: [{ MediaStreams: [{ Language: "Space English" }] }] }]);
    }, "Language", "eng");
    assert.deepEqual(language, [{ Ids: "media-1" }]);

    assert.deepEqual(await resolveFilters(async () => page([]), "Language", "eng"), []);
});

test("Language accepts ISO codes and full English names", async () => {
    for (const term of ["eng", "en", "english", "English"]) {
        const filters = await resolveFilters(async () => page([
            { Id: "english-1", MediaSources: [{ MediaStreams: [{ Language: "eng" }] }] },
            { Id: "english-2", MediaSources: [{ MediaStreams: [{ Language: "English" }] }] }
        ]), "Language", term);
        assert.deepEqual(filters, [{ Ids: "english-1,english-2" }]);
    }
});

test("Genre and Tag prefer Filters endpoint and fall back to paginated Items", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        const fromFilters = await resolveFilters(async (path, params) => {
            assert.equal(path, "Items/Filters");
            assert.equal(params.Recursive, true);
            return { [key]: ["Action", "Action & Adventure"] };
        }, mode, "Action", undefined);
        assert.deepEqual(fromFilters, [{ [key]: "Action|Action & Adventure" }]);

        const fallback = await resolveFilters(async (path, params) => {
            if (path === "Items/Filters") throw Object.assign(new Error("missing"), { status: 404 });
            assert.equal(path, "Items");
            assert.equal(params.Fields, key);
            return page([{ Id: "1", [key]: ["Action", "Drama"] }], 1);
        }, mode, "Action", undefined);
        assert.deepEqual(fallback, [{ [key]: "Action" }]);
    }
});

test("Genre and Tag scan paginated media metadata and return exact filters", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        const request = async (path, params) => {
            assert.equal(path, "Items");
            assert.equal(params.Recursive, true);
            assert.equal(params.Fields, key);
            if (params.StartIndex === 0) {
                return page([
                    { Id: "1", [key]: ["Action", "Drama"] },
                    { Id: "2", [key]: ["Action & Adventure"] }
                ], 3);
            }
            return page([{ Id: "3", [key]: ["Animation"] }], 3);
        };
        const filters = await resolveFilters(request, mode, "Action", undefined);
        assert.deepEqual(filters, [{ [key]: "Action|Action & Adventure" }]);

        const none = await resolveFilters(async () => page([], 0), mode, "missing", undefined);
        assert.deepEqual(none, []);
    }
});

test("default selection supports all filters and falls back only when hidden", () => {
    for (const mode of MODES) {
        assert.equal(selectionBehavior({ DefaultSelection: mode }).defaultSelection, mode);
        assert.equal(initialSelection(MODES, mode), mode);
    }
    assert.equal(initialSelection(["Director", "Tag"], "Title"), "Director");
    assert.equal(initialSelection([], "Title"), undefined);
    assert.throws(() => selectionBehavior({ DefaultSelection: "Invalid" }), /unsupported/);
});

test("Songs are represented as list rows with artist album and duration", () => {
    assert.match(require("node:fs").readFileSync("web/jellydiscover.js", "utf8"), /jd-song-list/);
    assert.match(require("node:fs").readFileSync("web/jellydiscover.js", "utf8"), /jd-song-duration/);
    assert.match(require("node:fs").readFileSync("web/jellydiscover.js", "utf8"), /RunTimeTicks/);
});

test("core search classes expose no UI load-more state", () => {
    assert.equal(typeof new MovieSearch(() => page([]), []).hasMore, "boolean");
    assert.equal(typeof new AndMovieSearch(() => page([]), []).hasMore, "boolean");
});

test("AND intersects complete field results across pages and buffers excess matches", async () => {
    const all = Array.from({ length: 145 }, (_, index) => movie(index));
    const accepted = all.filter((_, index) => index >= 10 && index < 135);
    const request = async (_path, params) => {
        assert.equal(params.ParentId, "library");
        const values = params.SearchTerm ? all : accepted;
        return page(values.slice(params.StartIndex, params.StartIndex + params.Limit), values.length);
    };
    const search = new AndMovieSearch(request, [[{ SearchTerm: "Movie" }], [{ Tags: "matched" }]], "library");
    const results = [...await search.next(), ...await search.next(), ...await search.next()];
    assert.deepEqual(results.map(item => item.Id), accepted.map(item => item.Id));
    assert.equal(results.length, 125);
    assert.equal(search.hasMore, false);
});

test("AND preserves OR groups within a field and intersects all fields", async () => {
    const request = async (_path, params) => {
        const values = params.SearchTerm ? [movie(1), movie(2), movie(3)]
            : params.Tags === "a" ? [movie(1)] : params.Tags === "b" ? [movie(2)]
                : [movie(2), movie(3)];
        return page(values);
    };
    const search = new AndMovieSearch(request, [
        [{ SearchTerm: "Movie" }], [{ Tags: "a" }, { Tags: "b" }], [{ Genres: "genre" }]
    ]);
    assert.deepEqual(await search.next(), [movie(2)]);
});

test("AND handles an empty field without querying all movies", async () => {
    const search = new AndMovieSearch(() => assert.fail("must not fetch"), [[{ SearchTerm: "movie" }], []]);
    assert.deepEqual(await search.next(), []);
    assert.equal(search.hasMore, false);
    const groups = await resolveSelectionGroups(async () => page([]), ["Title", "Actor"], "movie");
    assert.deepEqual(groups, [[{ SearchTerm: "movie" }], []]);
});

test("AND verifies separate actor and director roles and propagates failures", async () => {
    const request = async (_path, params) => page([
        { ...movie(1), People: [{ Id: "person", Type: params.PersonTypes }] },
        { ...movie(2), People: [{ Id: "person", Type: "Actor" }] }
    ]);
    const search = new AndMovieSearch(request, [
        [{ PersonIds: "person", PersonTypes: "Actor" }],
        [{ PersonIds: "person", PersonTypes: "Director" }]
    ]);
    assert.deepEqual((await search.next()).map(item => item.Id), ["1"]);
    const failure = new AndMovieSearch(async () => { throw new Error("HTTP 500"); },
        [[{ Tags: "a" }], [{ Genres: "b" }]]);
    await assert.rejects(failure.next(), /HTTP 500/);
});

test("configured display order also controls OR query order", async () => {
    const filters = await resolveSelections(async (path, params) => {
        assert.equal(path, "Items");
        assert.equal(params.Fields, "Tags");
        return page([{ Id: "1", Tags: ["Space"] }]);
    }, ["Title", "Tag"], "Space", undefined, ["Tag", "Title"]);
    assert.deepEqual(filters, [{ Tags: "Space" }, { SearchTerm: "Space" }]);
});

test("combined fields use separate OR queries and deduplicate overlapping matches across pages", async () => {
    const titleMatches = Array.from({ length: 65 }, (_, index) => movie(index));
    const actorMatches = [...titleMatches.slice(60), movie(65), movie(66)]
        .map(item => ({ ...item, People: [{ Id: "actor", Type: "Actor" }] }));
    const request = async (path, params) => {
        if (path === "Persons") {
            assert.equal(params.SearchTerm, "shared");
            assert.equal(params.ParentId, "library");
            return page([{ Id: "actor" }]);
        }
        assert.equal(path, "Items");
        assert.equal(params.ParentId, "library");
        assert.equal(params.IncludeItemTypes, undefined);
        assert.ok(params.ExcludeItemTypes.includes("Folder"));
        assert.ok(!(params.SearchTerm && params.PersonIds), "OR must not become AND");
        const matches = params.SearchTerm ? titleMatches : actorMatches;
        return page(matches.slice(params.StartIndex, params.StartIndex + params.Limit), matches.length);
    };
    const filters = await resolveSelections(request, ["Actor", "Title", "Title"], "shared", "library");
    assert.deepEqual(filters, [
        { SearchTerm: "shared" }, { PersonIds: "actor", PersonTypes: "Actor,GuestStar" }
    ]);
    const search = new MovieSearch(request, filters, "library");
    const first = await search.next();
    const second = await search.next();
    assert.equal(first.length, 60);
    assert.equal(second.length, 7);
    assert.equal(new Set([...first, ...second].map(item => item.Id)).size, 67);
    assert.equal(search.hasMore, false);
});

test("all selected fields resolve separately while Genre and Tag share a metadata lookup", async () => {
    let metadataCalls = 0;
    const filters = await resolveSelections(async (path, params) => {
        if (path === "Items" && params.Fields === "Genres") {
            metadataCalls++;
            return page([{ Id: "genre-1", Genres: ["Space opera"] }], 1);
        }
        if (path === "Items" && params.Fields === "Tags") {
            metadataCalls++;
            return page([{ Id: "tag-1", Tags: ["Space"] }], 1);
        }
        if (path === "Studios") return page([{ Id: "studio-1", Name: "Space Studio" }]);
        if (path === "Artists") return page([{ Id: "artist-1", Name: "Space Artist" }]);
        if (path === "Items") {
            if (params.IncludeItemTypes === "BoxSet") return page([{ Id: "collection-1", Name: "Space Collection" }]);
            if (params.IncludeItemTypes === "MusicAlbum") return page([{ Id: "album-1", Name: "Space Album" }]);
            return page([{ Id: "media-1", MediaSources: [{ MediaStreams: [{ Language: "Space English" }] }] }]);
        }
        if (path === "Persons") return page([{ Id: params.PersonTypes === "Director" ? "director" : "actor" }]);
        throw new Error(`Unexpected lookup: ${path}`);
    }, ["Actor", "Director", "Genre", "Tag", "Studio", "Collection", "Artist", "Album", "Language", "Title"], "Space");
    assert.equal(metadataCalls, 2);
    assert.ok(filters.some(filter => filter.SearchTerm === "Space"));
    assert.ok(filters.some(filter => filter.PersonIds === "actor"));
    assert.ok(filters.some(filter => filter.PersonIds === "director"));
    assert.ok(filters.some(filter => filter.Genres === "Space opera"));
    assert.ok(filters.some(filter => filter.Tags === "Space"));
    assert.ok(filters.some(filter => filter.StudioIds === "studio-1"));
    assert.ok(filters.some(filter => filter.ParentId === "collection-1"));
    assert.ok(filters.some(filter => filter.ArtistIds === "artist-1"));
    assert.ok(filters.some(filter => filter.AlbumIds === "album-1"));
    assert.ok(filters.some(filter => filter.Ids === "media-1"));
});

test("a field without matches does not suppress other selected fields", async () => {
    const filters = await resolveSelections(async () => page([]), ["Title", "Actor"], "Alien");
    assert.deepEqual(filters, [{ SearchTerm: "Alien" }]);
});

test("empty or invalid selections fail explicitly without making requests", async () => {
    const request = () => assert.fail("must not fetch");
    await assert.rejects(resolveSelections(request, [], "Alien"), /Select at least one/);
    await assert.rejects(resolveSelections(request, ["Title", "invalid"], "Alien"), /Unknown/);
});

test("all five modes are available and Title uses movie search rather than metadata filters", async () => {
    assert.deepEqual(MODES, ["Title", "Genre", "Tag", "Actor", "Director", "Studio", "Collection", "Artist", "Album", "Language"]);
    const filters = await resolveFilters(() => assert.fail("unexpected lookup"), "Title", " Alien ");
    assert.deepEqual(filters, [{ SearchTerm: "Alien" }]);
    const calls = [];
    const search = new MovieSearch(async (path, params) => {
        calls.push({ path, params });
        return page([movie(1)]);
    }, filters, "library");
    assert.deepEqual(await search.next(), [movie(1)]);
    assert.equal(calls[0].path, "Items");
    assert.equal(calls[0].params.IncludeItemTypes, undefined);
    assert.ok(calls[0].params.ExcludeItemTypes.includes("Folder"));
    assert.equal(calls[0].params.Recursive, true);
    assert.equal(calls[0].params.ParentId, "library");
    assert.equal(calls[0].params.SearchTerm, "Alien");
});

for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
    test(`${mode} scans media metadata case-insensitively and uses OR filters`, async () => {
        const request = async (path, params) => {
            assert.equal(path, "Items");
            assert.equal(params.Fields, key);
            assert.equal(params.ParentId, "library");
            return page([{ Id: "1", [key]: ["Science Fiction", "science documentary", "Comedy", "Science Fiction"] }], 1);
        };
        assert.deepEqual(await resolveFilters(request, mode, " SCIENCE ", "library"),
            [{ [key]: "Science Fiction|science documentary" }]);
        assert.deepEqual(await resolveFilters(async () => page([], 0), mode, "unmatched", "library"), []);
    });
}

for (const [mode, role] of [["Actor", "Actor,GuestStar"], ["Director", "Director"]]) {
    test(`${mode} looks up every person page and restricts the credit role again on movies`, async () => {
        const calls = [];
        const request = async (path, params) => {
            calls.push({ path, params });
            return params.StartIndex === 0 ? page([{ Id: "a" }, { Id: "b" }], 3) : page([{ Id: "c" }], 3);
        };
        const filters = await resolveFilters(request, mode, "smith", "library");
        assert.deepEqual(filters, [{ PersonIds: "a,b,c", PersonTypes: role }]);
        assert.deepEqual(calls.map(call => call.params.StartIndex), [0, 2]);
        for (const call of calls) {
            assert.equal(call.path, "Persons");
            assert.equal(call.params.SearchTerm, "smith");
            assert.equal(call.params.PersonTypes, role);
            assert.equal(call.params.ParentId, "library");
        }
    });
}

test("no matching metadata or people never becomes an unfiltered movie query", async () => {
    const filters = await resolveFilters(async () => page([]), "Actor", "unknown");
    const search = new MovieSearch(() => assert.fail("must not fetch all movies"), filters);
    assert.deepEqual(await search.next(), []);
    assert.equal(search.hasMore, false);
});

test("pagination supports draining more than 60 media items completely", async () => {    const all = Array.from({ length: 125 }, (_, index) => movie(index));
    const starts = [];
    const search = new MovieSearch(async (_path, params) => {
        starts.push(params.StartIndex);
        return page(all.slice(params.StartIndex, params.StartIndex + params.Limit), all.length);
    }, [{ SearchTerm: "Movie" }]);
    assert.equal((await search.next()).length, 60);
    assert.equal(search.hasMore, true);
    assert.equal((await search.next()).length, 60);
    assert.equal((await search.next()).length, 5);
    assert.equal(search.hasMore, false);
    assert.deepEqual(starts, [0, 60, 120]);
});

test("metadata groups are deduplicated, including duplicate-only pages", async () => {
    const all = Array.from({ length: 65 }, (_, index) => movie(index));
    const search = new MovieSearch(async (_path, params) =>
        page(all.slice(params.StartIndex, params.StartIndex + params.Limit), all.length),
    [{ Tags: "one" }, { Tags: "two" }]);
    assert.equal((await search.next()).length, 60);
    assert.equal((await search.next()).length, 5);
    assert.equal(search.hasMore, false);
    assert.equal(search.seen.size, 65);
});

test("actor/director movie credits are verified even when the server ignores PersonTypes", async () => {
    const all = [
        { ...movie(1), People: [{ Id: "RID-LEY", Type: "Actor" }] },
        { ...movie(2), People: [{ Id: "ridley", Type: "Director" }] },
        { ...movie(3), People: [{ Id: "someone", Type: "Director" }, { Id: "ridley", Type: "Actor" }] }
    ];
    const search = new MovieSearch(async (_path, params) => {
        assert.equal(params.Fields, "People");
        return page(all.slice(params.StartIndex, params.StartIndex + 1), all.length);
    }, [{ PersonIds: "RID-LEY", PersonTypes: "Director" }]);
    assert.deepEqual(await search.next(), [all[1]]);
    assert.equal(search.hasMore, false);
});

test("Actor includes GuestStar, rejects unrelated credits and fails on unavailable People", async () => {
    const search = new MovieSearch(async () => page([
        { ...movie(1), People: [{ Id: "actor", Type: "GuestStar" }] },
        { ...movie(2), People: [{ Id: "actor", Type: "Director" }] }
    ]), [{ PersonIds: "actor", PersonTypes: "Actor,GuestStar" }]);
    assert.deepEqual((await search.next()).map(item => item.Id), ["1"]);
    const missingCredits = new MovieSearch(async () => page([movie(1)]),
        [{ PersonIds: "actor", PersonTypes: "Actor" }]);
    await assert.rejects(missingCredits.next(), /role verification/);
});

test("large person/filter lists are URL-sized and do not drop values", () => {
    const values = Array.from({ length: 150 }, (_, index) => `person-${index}-${"x".repeat(30)}`);
    const groups = splitValues(values, ",");
    assert.ok(groups.length > 1);
    assert.ok(groups.every(group => encodeURIComponent(group).length <= 1500));
    assert.deepEqual(groups.flatMap(group => group.split(",")), values);
    assert.throws(() => splitValues(["has|pipe"], "|"), /cannot be represented/);
});

test("API requests use signed-in user/token and preserve server base paths", async () => {
    const client = {
        getCurrentUserId: () => "restricted-user",
        accessToken: () => "test-token",
        getUrl: (path, params) => `https://example.test/jellyfin/${path}?${new URLSearchParams(params)}`
    };
    const signal = new AbortController().signal;
    const request = createRequest(client, async (url, options) => {
        assert.ok(url.startsWith("https://example.test/jellyfin/Items?"));
        const params = new URL(url).searchParams;
        assert.equal(params.get("UserId"), "restricted-user");
        assert.equal(params.get("SearchTerm"), "A & B / C");
        assert.equal(options.headers["Accept"], "application/json");
        assert.equal(options.signal, signal);
        assert.equal(options.credentials, "same-origin");
        return { ok: true, json: async () => page([]) };
    }, signal);
    await request("Items", { UserId: "different-user", SearchTerm: "A & B / C" });
});

test("signed-out or unsupported clients fail explicitly", () => {
    assert.throws(() => createRequest({}, () => {}, new AbortController().signal), /signed-in web API client/);
    assert.throws(() => createRequest({
        getCurrentUserId: () => "", accessToken: () => "", getUrl: () => ""
    }, () => {}, new AbortController().signal), /Sign in/);
});

test("HTTP errors are not turned into empty successful results", async () => {
    const client = { getCurrentUserId: () => "u", accessToken: () => "t", getUrl: () => "/Items" };
    const request = createRequest(client, async () => ({ ok: false, status: 403 }), new AbortController().signal);
    await assert.rejects(request("Items", {}), /HTTP 403/);
});

test("cancellation prevents fetch and rejects responses that arrived after cancellation", async () => {
    const client = { getCurrentUserId: () => "u", accessToken: () => "t", getUrl: () => "/Items" };
    const controller = new AbortController();
    const request = createRequest(client, async () => {
        controller.abort();
        return { ok: true, json: async () => page([]) };
    }, controller.signal);
    await assert.rejects(request("Items", {}), { name: "AbortError" });
    const cancelled = createRequest(client, () => assert.fail("must not fetch"), controller.signal);
    await assert.rejects(cancelled("Items", {}), { name: "AbortError" });
});

test("session changes before or during a request prevent results from being returned", async () => {
    let userId = "first";
    const client = { getCurrentUserId: () => userId, accessToken: () => "t", getUrl: () => "/Items" };
    const request = createRequest(client, async () => {
        userId = "second";
        return { ok: true, json: async () => page([movie(1)]) };
    }, new AbortController().signal);
    await assert.rejects(request("Items", {}), /session changed/);
    await assert.rejects(request("Items", {}), /session changed/);
});

test("malformed API responses, missing IDs/types and stalled pages fail explicitly", async () => {
    await assert.rejects(resolveFilters(async () => ({}), "Genre", "sci"), /unsupported search response/);
    await assert.rejects(resolveFilters(async () => page([{}]), "Actor", "smith"), /without an ID/);
    await assert.rejects(resolveFilters(async () => page([], 5), "Director", "smith"), /pagination stopped/);
    for (const response of [{}, page([{ ...movie(1), Id: "" }]), page([{ ...movie(1), Type: "" }]), page([], 5)]) {
        const search = new MovieSearch(async () => response, [{ SearchTerm: "movie" }]);
        await assert.rejects(search.next(), /unsupported|pagination stopped/);
    }
    await assert.rejects(resolveFilters(() => {}, "invalid", "term"), /Unknown/);
    await assert.rejects(resolveFilters(() => {}, "Title", "  "), /Enter a search term/);
});

test("all media types participate in Title, metadata, OR and AND searches", async () => {
    const items = ["Movie", "Series", "Season", "Episode", "Audio", "MusicAlbum", "MusicArtist",
        "MusicVideo", "Video", "Book", "AudioBook", "Photo", "PhotoAlbum", "BoxSet", "Playlist", "LiveTvChannel"]
        .map((Type, index) => ({ Id: String(index), Name: `Shared ${Type}`, Type }));
    for (const filters of [[{ SearchTerm: "Shared" }], [{ Tags: "Shared" }], [{ Genres: "Shared" }],
        [{ SearchTerm: "Shared" }, { Tags: "Shared" }]]) {
        const search = new MovieSearch(async (path, params) => {
            assert.equal(path, "Items");
            assert.equal(params.IncludeItemTypes, undefined);
            assert.equal(params.Recursive, true);
            return page(items);
        }, filters);
        assert.deepEqual(await search.next(), items);
    }
    const intersection = new AndMovieSearch(async (_path, params) =>
        page(params.SearchTerm ? items : items.filter(item => item.Type !== "Movie")),
    [[{ SearchTerm: "Shared" }], [{ Tags: "Shared" }]]);
    assert.deepEqual(await intersection.next(), items.filter(item => item.Type !== "Movie"));
    const credits = items.map(item => ({ ...item, People: [{ Id: "actor", Type: "Actor" }] }));
    const actors = new MovieSearch(async () => page(credits), [{ PersonIds: "actor", PersonTypes: "Actor" }]);
    assert.deepEqual(await actors.next(), credits);
    const directors = new MovieSearch(async () => page(credits), [{ PersonIds: "actor", PersonTypes: "Director" }]);
    assert.deepEqual(await directors.next(), []);
});
