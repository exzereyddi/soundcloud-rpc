/** Prepare the visible section, not unrelated sidebar previews or authentication data. */
export function shouldPrepareSnapshot(pageHref: string, apiHref: string): boolean {
    try {
        const page = new URL(pageHref);
        const api = new URL(apiHref);
        if (page.origin !== 'https://soundcloud.com' || api.origin !== 'https://api-v2.soundcloud.com') return false;
        const limit = Number(api.searchParams.get('limit'));
        if (limit > 0 && limit < 8) return false;
        const path = api.pathname;
        if (/^\/(feed|stream)\/?$/.test(page.pathname)) return path === '/stream';
        if (page.pathname === '/search') return /^\/search(?:\/(tracks|users|playlists|albums))?$/.test(path);
        if (page.pathname === '/discover') return path === '/mixed-selections';
        if (page.pathname === '/you/history') return path === '/me/play-history/tracks';
        const segments = page.pathname.split('/').filter(Boolean);
        const section = segments[1];
        const endpoints: Record<string, RegExp> = {
            tracks: /^\/users\/\d+\/(tracks|popular-tracks)$/,
            likes: /^\/users\/\d+\/(track_likes|likes)$/,
            reposts: /^\/(?:users\/\d+\/(?:reposts|track_and_playlist_reposts)|stream\/users\/\d+\/reposts)$/,
            albums: /^\/users\/\d+\/albums$/,
            sets: /^\/users\/\d+\/(playlists|playlists_without_albums)$/,
            following: /^\/users\/\d+\/followings$/,
            followers: /^\/users\/\d+\/followers$/,
            comments: /^\/users\/\d+\/comments$/,
        };
        if (section && endpoints[section]) return endpoints[section].test(path);
        if (segments.length === 1 && !['you', 'search', 'discover', 'upload', 'settings'].includes(segments[0]))
            return /^\/(?:users\/\d+\/(?:tracks|popular-tracks)|stream\/users\/\d+)$/.test(path);
        return segments.length === 2 && /^\/tracks\/\d+\/related$/.test(path);
    } catch {
        return false;
    }
}
