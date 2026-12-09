import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { hashUrl, joinSafe } from './lanServerService';

describe('hashUrl', () => {
    it('returns a 64-char lowercase hex sha256 digest', () => {
        expect(hashUrl('https://i1.sndcdn.com/artworks-x.jpg')).toMatch(/^[0-9a-f]{64}$/);
    });

    it('is deterministic for the same url', () => {
        const url = 'https://sndcdn.com/artworks-y.png';
        expect(hashUrl(url)).toBe(hashUrl(url));
    });

    it('matches node crypto sha256', () => {
        const url = 'https://example.com/a.jpg';
        const expected = crypto.createHash('sha256').update(url).digest('hex');
        expect(hashUrl(url)).toBe(expected);
    });

    it('produces different hashes for different urls', () => {
        expect(hashUrl('https://example.com/a')).not.toBe(hashUrl('https://example.com/b'));
    });
});

describe('joinSafe', () => {
    const root = path.join(os.tmpdir(), 'lan-root');

    it('joins a simple relative id inside root', () => {
        expect(joinSafe(root, 'abc.mp3')).toBe(path.join(root, 'abc.mp3'));
    });

    it('joins a nested relative id inside root', () => {
        expect(joinSafe(root, 'sub/dir/file.json')).toBe(path.join(root, 'sub/dir/file.json'));
    });

    it('returns null on unix-style path traversal', () => {
        expect(joinSafe(root, '../x')).toBeNull();
        expect(joinSafe(root, 'a/../../b')).toBeNull();
    });

    it('returns null on windows-style path traversal', () => {
        expect(joinSafe(root, '..\\x')).toBeNull();
        expect(joinSafe(root, 'a\\..\\..\\b')).toBeNull();
    });

    it('returns null for root itself', () => {
        expect(joinSafe(root, '..')).toBeNull();
    });

    it('accepts ".." segments that stay inside root', () => {
        expect(joinSafe(root, 'a/../b.txt')).toBe(path.join(root, 'b.txt'));
    });
});
