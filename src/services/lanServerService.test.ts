import * as vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { LanServerService } from './lanServerService';
import { validateTrackInfo } from '../validation';

describe('LAN widget renders metadata as text', () => {
    class Node {
        className = '';
        textContent = '';
        href = '';
        target = '';
        rel = '';
        children: Node[] = [];
        constructor(public tag: string) {}
        append(...nodes: Node[]) {
            this.children.push(...nodes);
        }
        replaceChildren(...nodes: Node[]) {
            this.children = nodes;
        }
        set innerHTML(_html: string) {
            throw new Error('untrusted HTML sink used');
        }
    }
    async function render(track: unknown) {
        const service = new LanServerService(
            { get: (_key: string, fallback: unknown) => fallback },
            () => track,
            () => ({}),
            () => null,
        );
        const root = new Node('div');
        const context = vm.createContext({
            URL,
            encodeURIComponent,
            document: { createElement: (tag: string) => new Node(tag), getElementById: () => root },
            fetch: vi.fn(async () => ({ json: async () => ({ track }) })),
            setInterval: vi.fn(),
        });
        const html: string = (service as any).widgetHtml();
        vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)![1], context);
        await context.tick();
        return root;
    }
    it('keeps literal markup in validated titles and authors out of HTML', async () => {
        const root = await render(
            validateTrackInfo({
                title: '<b>Fixture</b>',
                author: '<i>Artist</i>',
                isPlaying: true,
                url: 'https://soundcloud.com/fixture/track',
            }),
        );
        expect(root.children.find((node) => node.className === 't')?.textContent).toBe('<b>Fixture</b>');
        expect(root.children.find((node) => node.className === 'a')?.textContent).toBe('<i>Artist</i>');
        expect(root.children.find((node) => node.tag === 'a')).toMatchObject({
            href: 'https://soundcloud.com/fixture/track',
            rel: 'noopener noreferrer',
        });
    });
    it('does not create an open-track link for an unsafe URL scheme', async () => {
        const root = await render({ title: 'Fixture', author: 'Artist', url: 'javascript:void(0)' });
        expect(root.children.some((node) => node.tag === 'a')).toBe(false);
    });
});
