import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizePageUrl, PageResumeService } from './pageResumeService';

const dirs: string[] = [];
const services: PageResumeService[] = [];
function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-page-resume-'));
    dirs.push(dir);
    const file = path.join(dir, 'positions.json');
    const service = new PageResumeService(file);
    services.push(service);
    return { file, service };
}
afterEach(() => {
    services.splice(0).forEach((service) => service.flush());
    dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});
const position = (href = 'https://soundcloud.com/you/likes') => ({
    href,
    anchor: '/artist/track',
    anchorOffset: -25,
    scrollY: 12340,
    savedAt: Date.now(),
});

describe('page resume storage', () => {
    it('normalizes tracking while preserving meaningful search and rejecting foreign origins', () => {
        expect(normalizePageUrl('https://soundcloud.com/search?utm_source=x&q=hello&filter=tracks#x')).toBe(
            '/search?filter=tracks&q=hello',
        );
        expect(normalizePageUrl('https://soundcloud.com/search?q=bye')).not.toBe('/search?q=hello');
        for (const href of [
            'file:///tmp/x',
            'https://evil.test/you/likes',
            'https://soundcloud.com.evil.test/x',
            'javascript:1',
        ]) {
            expect(normalizePageUrl(href)).toBeNull();
        }
    });
    it('survives disk reload and separates accounts and search queries', () => {
        const { file, service } = fixture();
        service.save('a', position());
        service.save('a', { ...position('https://soundcloud.com/search?q=one'), scrollY: 90 });
        service.flush();
        const restored = new PageResumeService(file);
        expect(restored.get('a', position().href)?.anchor).toBe('/artist/track');
        expect(restored.get('b', position().href)).toBeNull();
        expect(restored.get('a', 'https://soundcloud.com/search?q=two')).toBeNull();
        expect(restored.get('a', 'https://soundcloud.com/search?q=one')?.scrollY).toBe(90);
    });
    it('accepts top-of-page and rejects malformed or unsafe records', () => {
        const { service } = fixture();
        service.save('a', { ...position(), scrollY: 0, anchor: null, anchorOffset: 0 });
        expect(service.get('a', position().href)?.scrollY).toBe(0);
        for (const payload of [
            null,
            {},
            { ...position(), scrollY: Infinity },
            { ...position(), anchor: 'https://evil.test/x' },
            { ...position(), scrollY: -1 },
        ]) {
            expect(service.save('a', payload)).toBe(false);
        }
        expect(service.get('a', position().href)?.scrollY).toBe(0);
    });
    it('recovers from corrupt storage and never loads malformed records', () => {
        const { file } = fixture();
        fs.writeFileSync(file, '{broken');
        const service = new PageResumeService(file);
        expect(service.get('a', position().href)).toBeNull();
        service.save('a', position());
        service.flush();
        expect(() => JSON.parse(fs.readFileSync(file, 'utf8'))).not.toThrow();
    });
    it('bounds retained routes', () => {
        const { file, service } = fixture();
        for (let i = 0; i < 510; i++) service.save('a', position(`https://soundcloud.com/user/track-${i}`));
        service.flush();
        expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).length).toBeLessThanOrEqual(500);
        expect(service.get('a', 'https://soundcloud.com/user/track-509')).not.toBeNull();
    });
    it('drops expired and malformed individual records from otherwise valid JSON', () => {
        const { file } = fixture();
        fs.writeFileSync(
            file,
            JSON.stringify({
                [JSON.stringify(['a', '/you/likes'])]: { ...position(), savedAt: Date.now() - 91 * 86400_000 },
                [JSON.stringify(['a', '/you/sets'])]: {
                    ...position('https://soundcloud.com/you/sets'),
                    scrollY: 'bad',
                },
                [JSON.stringify(['a', '/artist'])]: position('https://soundcloud.com/artist'),
                bad: position(),
            }),
        );
        const restored = new PageResumeService(file);
        expect(restored.get('a', position().href)).toBeNull();
        expect(restored.get('a', 'https://soundcloud.com/you/sets')).toBeNull();
        expect(restored.get('a', 'https://soundcloud.com/artist')).not.toBeNull();
    });
    it('returns copies so callers cannot mutate saved bookmarks', () => {
        const { service } = fixture();
        service.save('a', position());
        const saved = service.get('a', position().href)!;
        saved.scrollY = 0;
        expect(service.get('a', position().href)?.scrollY).toBe(12340);
    });
});
