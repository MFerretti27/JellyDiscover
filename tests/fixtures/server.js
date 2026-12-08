"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { MODES, validateSettings, selectionBehavior } = require("../../web/jellydiscover.js");

let settings = { VisibleFilters: [...MODES], AllowMultipleSelection: true, MatchMode: "OR" };

const movies = [
    { Id: "alien", Name: "Alien", Type: "Movie", ProductionYear: 1979, Genres: ["Science Fiction"], Tags: ["Space"], People: [{ Id: "sigourney", Role: "Actor" }, { Id: "ridley", Role: "Director" }] },
    { Id: "blade", Name: "Blade Runner", Type: "Movie", ProductionYear: 1982, Genres: ["Science Fiction"], Tags: ["Dystopia"], People: [{ Id: "harrison", Role: "Actor" }, { Id: "ridley", Role: "Director" }] },
    { Id: "cameo", Name: "Director Cameo", Type: "Movie", Genres: ["Comedy"], Tags: ["Cameo"], People: [{ Id: "ridley", Role: "Actor" }] },
    { Id: "studio-1", Name: "Columbia Pictures", Type: "Studio", Genres: ["Drama"], Tags: ["Studio"] },
    { Id: "collection-1", Name: "Space Collection", Type: "BoxSet", Genres: ["Adventure"], Tags: ["Collection"] },
    { Id: "artist-1", Name: "David Bowie", Type: "MusicArtist", Genres: ["Rock"], Tags: ["Artist"] },
    { Id: "album-1", Name: "Heroes", Type: "MusicAlbum", Genres: ["Rock"], Tags: ["Album"] },
    ...["Series", "Season", "Episode", "Audio", "MusicAlbum", "MusicArtist", "MusicVideo",
        "Video", "Book", "AudioBook", "Photo", "PhotoAlbum", "BoxSet", "Playlist", "LiveTvChannel"].map(Type => ({
        Id: `media-${Type}`, Name: `Mixed ${Type}`, Type, Genres: ["Mixed"], Tags: ["Mixed"],
        People: [{ Id: "ridley", Role: "Director" }]
    })),
    ...Array.from({ length: 65 }, (_, index) => ({
        Id: `space-${index}`, Name: `Space Movie ${String(index).padStart(2, "0")}`,
        Type: "Movie", Genres: ["Science Fiction"], Tags: ["Space"], People: []
    }))
];
const people = [
    { Id: "sigourney", Name: "Sigourney Weaver" },
    { Id: "harrison", Name: "Harrison Ford" },
    { Id: "ridley", Name: "Ridley Scott" }
];

const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/settings") {
        const file = path.join(__dirname, "../../server/JellyDiscover/Configuration/configPage.html");
        const setup = `<script>
            window.ApiClient = {
                getCurrentUserId: () => "fixture-user",
                accessToken: () => "fixture-token",
                getUrl: path => "/jellyfin/" + path
            };
            document.addEventListener("DOMContentLoaded", () =>
                document.querySelector("#jellyDiscoverConfigurationPage").dispatchEvent(new Event("viewshow")));
        </script>`;
        response.setHeader("Content-Type", "text/html");
        response.end(fs.readFileSync(file, "utf8").replace("<head>", `<head>${setup}`));
        return;
    }
    if (url.pathname === "/" || url.pathname === "/jellydiscover.js") {
        const file = url.pathname === "/"
            ? path.join(__dirname, "search.html")
            : path.join(__dirname, "../../web/jellydiscover.js");
        response.setHeader("Content-Type", url.pathname === "/" ? "text/html" : "text/javascript");
        response.end(fs.readFileSync(file));
        return;
    }
    response.setHeader("Content-Type", "application/json");
    if (url.pathname === "/jellyfin/JellyDiscover/Settings") {
        if (request.headers["x-emby-token"] !== "fixture-token") {
            response.writeHead(403);
            response.end(JSON.stringify({ error: "Fixture requires authentication" }));
            return;
        }
        if (request.method === "PUT") {
            let body = "";
            request.on("data", chunk => { body += chunk; });
            request.on("end", () => {
                let value;
                try {
                    value = JSON.parse(body);
                    validateSettings(value);
                    selectionBehavior(value);
                } catch (error) {
                    response.writeHead(400);
                    response.end(JSON.stringify({ error: error.message }));
                    return;
                }
                settings = value;
                response.writeHead(204);
                response.end();
            });
        } else {
            response.end(JSON.stringify(settings));
        }
        return;
    }
    if (request.headers["x-emby-token"] !== "fixture-token" || url.searchParams.get("UserId") !== "fixture-user") {
        response.writeHead(403);
        response.end(JSON.stringify({ error: "Fixture requires user-scoped authentication" }));
        return;
    }
    const params = url.searchParams;
    let result;
    if (url.pathname === "/jellyfin/Studios") {
        result = movies.filter(movie => movie.Type === "Studio").filter(studio =>
            studio.Name.toLowerCase().includes(params.get("SearchTerm")?.toLowerCase() || ""));
    } else if (url.pathname === "/jellyfin/Artists") {
        result = movies.filter(movie => movie.Type === "MusicArtist").filter(artist =>
            artist.Name.toLowerCase().includes(params.get("SearchTerm")?.toLowerCase() || ""));
    } else if (url.pathname === "/jellyfin/Items/Filters") {
        result = {
            Genres: [...new Set(movies.flatMap(movie => movie.Genres))],
            Tags: [...new Set(movies.flatMap(movie => movie.Tags))]
        };
    } else if (url.pathname === "/jellyfin/Persons") {
        const roles = params.get("PersonTypes").split(",");
        result = people.filter(person => person.Name.toLowerCase().includes(params.get("SearchTerm").toLowerCase()) &&
            movies.some(movie => movie.People.some(credit => credit.Id === person.Id && roles.includes(credit.Role))));
    } else if (url.pathname === "/jellyfin/Items") {
        result = movies.filter(movie => {
            if (params.has("IncludeItemTypes") && !params.get("IncludeItemTypes").split(",").includes(movie.Type)) return false;
            if (params.has("ExcludeItemTypes") && params.get("ExcludeItemTypes").split(",").includes(movie.Type)) return false;
            if (params.has("SearchTerm") && !movie.Name.toLowerCase().includes(params.get("SearchTerm").toLowerCase())) return false;
            for (const key of ["Genres", "Tags"]) {
                if (params.has(key) && !movie[key].some(value => params.get(key).split("|").includes(value))) return false;
            }
            return !params.has("PersonIds") || movie.People.some(credit =>
                params.get("PersonIds").split(",").includes(credit.Id) &&
                params.get("PersonTypes").split(",").includes(credit.Role));
        }).sort((a, b) => a.Name.localeCompare(b.Name));
    } else {
        response.writeHead(404);
        response.end(JSON.stringify({ error: "Unknown fixture route" }));
        return;
    }
    if (Array.isArray(result)) {
        const start = Number(params.get("StartIndex") || 0);
        const limit = Number(params.get("Limit") || 100);
        const items = result.slice(start, start + limit).map(item => ({
            ...item,
            ...(item.People ? { People: item.People.map(credit => ({ Id: credit.Id, Type: credit.Role })) } : {})
        }));
        result = { Items: items, TotalRecordCount: result.length };
    }
    response.end(JSON.stringify(result));
});

server.listen(0, "127.0.0.1", () => {
    console.log(`JellyDiscover fixture: http://127.0.0.1:${server.address().port}`);
});
