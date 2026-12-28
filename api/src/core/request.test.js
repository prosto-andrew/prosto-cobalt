// downloads media the way a client does: POST / -> /tunnel, against a real
// cobalt instance. only the service itself is replaced (see test-instance.js).
import test from "node:test";
import net from "node:net";
import http from "node:http";
import assert from "node:assert/strict";
import { join } from "node:path";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";

import ffmpegPath from "ffmpeg-static";

const API_DIR = fileURLToPath(new URL("../../", import.meta.url));
const TEST_INSTANCE = new URL("../util/test-instance.js", import.meta.url).href;
const PHOTO = "definitely a photo";

// the space makes sure that file urls get decoded
const dir = await mkdtemp(join(tmpdir(), "cobalt request-"));
const key = randomUUID();
const keyFile = join(dir, "keys.json");
await writeFile(keyFile, JSON.stringify({ [key]: { limit: "unlimited" } }));

// (ffmpeg only looks for "/" when it decides where to put init.mp4)
const mediaDir = dir.replaceAll("\\", "/");
const encode = spawnSync(ffmpegPath, [
    "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc=duration=2:size=160x90:rate=10",
    "-f", "lavfi", "-i", "sine=duration=2",
    "-c:v", "libx264", "-g", "10", "-c:a", "aac",
    "-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod",
    "-hls_segment_type", "fmp4",
    "-hls_segment_filename", `${mediaDir}/seg%d.m4s`,
    `${mediaDir}/video.m3u8`,
]);
assert.equal(encode.status, 0, encode.stderr?.toString());

const listen = async (server) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server.address().port;
}

// must never be reached
const secretHits = [];
const secret = http.createServer((req, res) => {
    secretHits.push(req.url);
    res.end("secret");
});
const secretPort = await listen(secret);

const posts = {
    photo: {
        $type: "app.bsky.embed.images#view",
        images: [{ fullsize: "http://media.test/photo.jpg" }],
    },
    redirect: {
        $type: "app.bsky.embed.images#view",
        images: [{ fullsize: "http://media.test/redirect.jpg" }],
    },
    video: {
        $type: "app.bsky.embed.video#view",
        playlist: "https://video.bsky.app/watch/master.m3u8",
    },
};

// what instagram's pages know about a post. `embed` is all that the embed page
// has, `page` is in the html of the post, `login` requires a session cookie
const media = (name) => `http://media.test/instagram/${name}`;
const cover = { is_video: true, video_url: null, display_url: media("cover") };
const image = (name) => ({ image_versions2: { candidates: [{ url: media(name) }] } });
const video = (name) => ({
    media_type: 2, video_versions: [{ url: media(name) }], ...image("cover"),
});
const instagramPosts = {
    reel: { embed: cover, page: video("reel") },
    hidden: { embed: cover, login: video("hidden") },
    // the embed page can't be parsed at all
    broken: { login: video("broken") },
    photo: { embed: { is_video: false, display_url: media("photo") } },
    pagephoto: { page: { media_type: 1, ...image("pagephoto") } },
    carousel: { page: { media_type: 8, carousel_media: [
        { media_type: 1, ...image("first") }, video("second"),
    ] } },
};

const serveInstagram = (req, res, pathname) => {
    const [, name, embed ] = pathname.match(/^\/p\/(\w+)\/(embed)?/) ?? [];
    const post = instagramPosts[name];
    if (!post) return res.end("{}");

    if (embed) {
        if (!post.embed) return res.end("<html></html>");
        const contextJSON = JSON.stringify({ gql_data: { shortcode_media: post.embed } });
        return res.end(`"init",[],[${JSON.stringify({ contextJSON })}]],`);
    }

    const loggedIn = req.headers.cookie?.includes("sessionid=test-session");
    if (loggedIn) instagramLogins.push(name);
    const item = post.page ?? (loggedIn && post.login);
    // other posts are on the page too, and must not be downloaded instead
    const items = [{ code: "other", ...video("other") }];
    if (item) items.push({ code: name, ...item });
    res.end(`<script type="application/json" data-sjs>${JSON.stringify({ items })}</script>`);
}
const instagramLogins = [];

const origin = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://media.test");

    if (pathname.startsWith("/instagram/")) {
        return res.end(pathname.split("/").pop());
    }
    if (/^\/(p|api|graphql|ajax)\//.test(pathname)) {
        return serveInstagram(req, res, pathname);
    }

    if (pathname.startsWith("/xrpc/")) {
        const post = searchParams.get("uri").split("/").pop();
        return res.end(JSON.stringify({ thread: { post: { embed: posts[post] } } }));
    }

    switch (pathname) {
        case "/hls/master.m3u8":
            return res.end(
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nhttp://media.test/video.m3u8\n"
            );
        case "/photo.jpg":
            res.setHeader("content-type", "image/jpeg");
            return res.end(PHOTO);
        case "/redirect.jpg":
            res.writeHead(302, { location: `http://127.0.0.1:${secretPort}/` });
            return res.end();
    }

    if (pathname.endsWith(".m3u8")) {
        res.setHeader("content-type", "application/vnd.apple.mpegurl");
    }

    try {
        res.end(await readFile(join(dir, pathname.slice(1))));
    } catch {
        res.writeHead(404).end();
    }
});
const originPort = await listen(origin);

// stands in for the outgoing proxy of the user
const startProxy = async () => {
    const connects = [], plain = [];
    const server = http.createServer((req, res) => {
        plain.push(req.url);
        res.writeHead(502).end();
    });
    server.on("connect", (req, client, head) => {
        connects.push(req.url);
        const upstream = net.connect(originPort, "127.0.0.1", () => {
            client.write("HTTP/1.1 200 OK\r\n\r\n");
            upstream.write(head);
            upstream.pipe(client).pipe(upstream);
        });
        upstream.on("error", () => client.destroy());
        client.on("error", () => upstream.destroy());
    });
    return { server, port: await listen(server), connects, plain };
}

const startInstance = async (t, env = {}) => {
    const reserved = http.createServer();
    const port = await listen(reserved);
    reserved.close();
    await once(reserved, "close");

    const clean = Object.fromEntries(Object.entries(process.env).filter(
        ([ name ]) => !/^(https?_proxy|no_proxy|node_test_context)$/i.test(name)
    ));

    const instance = spawn(process.execPath, [
        "--import", TEST_INSTANCE, "src/cobalt.js"
    ], {
        cwd: API_DIR,
        env: {
            ...clean,
            API_URL: `http://127.0.0.1:${port}/`,
            API_PORT: String(port),
            API_KEY_URL: pathToFileURL(keyFile).href,
            TEST_ORIGIN_PORT: String(originPort),
            ...env,
        },
    });

    t.after(async () => {
        if (instance.exitCode === null) {
            instance.kill();
            await once(instance, "exit");
        }
    });

    let output = "";
    await new Promise((resolve, reject) => {
        const onData = (data) => {
            output += data;
            if (output.includes("api keys loaded")
                && (!env.COOKIE_PATH || output.includes("cookies loaded"))) resolve();
            if (output.includes("Failed loading API keys")) reject(new Error(output));
        }
        instance.stdout.on("data", onData);
        instance.stderr.on("data", onData);
        instance.once("exit", () => reject(new Error(`instance exited: ${output}`)));
    });

    const post = async (body, headers = { authorization: `Api-Key ${key}` }) => {
        const response = await fetch(`http://127.0.0.1:${port}/`, {
            method: "POST",
            headers: {
                accept: "application/json",
                "content-type": "application/json",
                ...headers,
            },
            body: JSON.stringify(body),
        });
        return response.json();
    }

    const download = async (name, options = {}) => {
        const result = await post({
            url: `https://bsky.app/profile/test.bsky.social/post/${name}`,
            ...options,
        });
        assert.equal(result.status, "tunnel", JSON.stringify(result));

        const response = await fetch(result.url);
        return {
            status: response.status,
            body: Buffer.from(await response.arrayBuffer()),
        };
    }

    return { post, download };
}

const assertPlayable = async (body, name) => {
    const file = join(dir, name);
    await writeFile(file, body);
    const { status, stderr } = spawnSync(ffmpegPath, [
        "-hide_banner", "-xerror", "-i", file, "-f", "null", "-"
    ]);
    assert.equal(status, 0, `${name} (${body.length} bytes): ${stderr}`);
    return stderr.toString();
}

test.after(async () => {
    origin.close();
    secret.close();
    await rm(dir, { recursive: true, force: true });
});

test("downloads through a tunnel", async (t) => {
    const { post, download } = await startInstance(t);

    const { error } = await post({ url: "https://bsky.app/profile/a/post/photo" }, {});
    assert.equal(error?.code, "error.api.auth.key.missing");

    const photo = await download("photo", { alwaysProxy: true });
    assert.equal(photo.status, 200);
    assert.equal(photo.body.toString(), PHOTO);

    const video = await download("video");
    const streams = await assertPlayable(video.body, "video.mp4");
    assert.match(streams, /Video: h264/);
    assert.match(streams, /Audio: aac/);

    const audio = await download("video", { downloadMode: "audio", audioFormat: "mp3" });
    assert.match(await assertPlayable(audio.body, "audio.mp3"), /Audio: mp3/);

    const redirect = await download("redirect");
    assert.doesNotMatch(redirect.body.toString(), /secret/);
    assert.deepEqual(secretHits, []);
});

test("downloads with an outgoing proxy", async (t) => {
    const proxy = await startProxy();
    t.after(() => {
        proxy.server.close();
        proxy.server.closeAllConnections();
    });

    // environment variables are case-insensitive on windows, so this has to
    // work together with the lowercase http_proxy that ffmpeg is started with
    const { download } = await startInstance(t, {
        HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
    });

    const video = await download("video");

    // ffmpeg must only talk to the internal tunnels, never to the proxy
    assert.deepEqual(proxy.plain, []);
    assert.ok(proxy.connects.includes("media.test:80"), proxy.connects.join());
    await assertPlayable(video.body, "proxied.mp4");
});

const instagramRequest = (post) => async (name) => {
    const result = await post({
        url: `https://www.instagram.com/reel/${name}/`,
        alwaysProxy: true,
    });
    if (result.status !== "tunnel") return result;
    return {
        filename: result.filename,
        body: await fetch(result.url).then(r => r.text()),
    };
}

test("instagram without an account", async (t) => {
    const { post } = await startInstance(t);
    const request = instagramRequest(post);

    assert.deepEqual(await request("reel"), {
        filename: "instagram_reel.mp4", body: "reel",
    });
    assert.deepEqual(await request("photo"), {
        filename: "instagram_photo.jpg", body: "photo",
    });
    assert.deepEqual(await request("pagephoto"), {
        filename: "instagram_pagephoto.jpg", body: "pagephoto",
    });

    const { status, picker } = await request("carousel");
    assert.equal(status, "picker");
    assert.deepEqual(picker.map(p => p.type), ["photo", "video"]);

    // the cover of a video must not be passed off as the post
    assert.equal((await request("hidden")).status, "error");
});

test("instagram logs in only when it has to", async (t) => {
    const cookieFile = join(dir, "cookies.json");
    await writeFile(cookieFile, JSON.stringify({
        instagram: ["sessionid=test-session; csrftoken=test"],
    }));
    const { post } = await startInstance(t, { COOKIE_PATH: cookieFile });
    const request = instagramRequest(post);

    assert.equal((await request("reel")).body, "reel");
    assert.deepEqual(instagramLogins, []);

    assert.deepEqual(await request("hidden"), {
        filename: "instagram_hidden.mp4", body: "hidden",
    });
    assert.equal((await request("broken")).body, "broken");
});
