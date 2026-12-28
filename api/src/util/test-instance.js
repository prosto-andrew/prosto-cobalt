// preloaded into a cobalt instance by core/request.test.js (node --import).
// replaces only the parts that need the internet:
// - bluesky (api, master playlists) and instagram are served by a local server
// - MEDIA_HOST resolves to a public address, but connects to that server
// everything else (auth, tunnels, ssrf checks, ffmpeg) is left untouched.
import dns from "node:dns";
import net from "node:net";

const origin = Number(process.env.TEST_ORIGIN_PORT);

const MEDIA_HOST = "media.test";
const MEDIA_ADDRESS = { address: "93.184.215.14", family: 4 };
const LOCAL_ADDRESS = { address: "127.0.0.1", family: 4 };

const respond = (address, options, callback) => options.all
    ? callback(null, [ address ])
    : callback(null, address.address, address.family);

const { fetch } = globalThis;
globalThis.fetch = (url, options) => {
    const { hostname, pathname, search } = new URL(url);
    if (!hostname.endsWith("bsky.app") && !hostname.endsWith(".instagram.com")) {
        throw new Error(`unexpected request to ${hostname}`);
    }
    return fetch(`http://127.0.0.1:${origin}${pathname}${search}`, options);
}

const { lookup } = dns;
dns.lookup = (host, options, callback) => host === MEDIA_HOST
    ? respond(MEDIA_ADDRESS, options, callback)
    : lookup(host, options, callback);

const { lookup: lookupAsync } = dns.promises;
dns.promises.lookup = async (host, options) => host === MEDIA_HOST
    ? [ MEDIA_ADDRESS ]
    : lookupAsync(host, options);

const { connect } = net;
net.connect = (options, ...args) => {
    if (options?.host !== MEDIA_HOST) {
        return connect(options, ...args);
    }

    return connect({
        ...options,
        port: origin,
        // the lookup of the ssrf-safe agent still has to accept the address
        lookup: (host, lookupOptions, callback) => options.lookup(
            host, lookupOptions, (err) => err
                ? callback(err)
                : respond(LOCAL_ADDRESS, lookupOptions, callback)
        ),
    }, ...args);
}
