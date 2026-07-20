import { describe, it, expect, beforeAll } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  buildCitations,
  formatAnswerPrompt,
  type Citation,
} from '../../services/rag-v2.js';

describe('rag-v2 service (F5)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  describe('buildCitations', () => {
    it('numbers sources [1], [2], [3] in order', () => {
      const sources = [
        { id: 'a', text: 'first', title: 'A', url: 'https://a' },
        { id: 'b', text: 'second', title: 'B', url: 'https://b' },
        { id: 'c', text: 'third', title: 'C', url: 'https://c' },
      ];
      const cits = buildCitations(sources);
      expect(cits.length).toBe(3);
      expect(cits[0]!.marker).toBe('[1]');
      expect(cits[0]!.title).toBe('A');
      expect(cits[2]!.marker).toBe('[3]');
    });
  });

  describe('formatAnswerPrompt', () => {
    it('renders the question and a numbered source list', () => {
      const prompt = formatAnswerPrompt('What is X?', [
        { marker: '[1]', title: 'Wiki', url: 'https://w', text: 'X is Y' },
        { marker: '[2]', title: 'Blog', url: 'https://b', text: 'X was Z' },
      ] as Citation[]);
      expect(prompt).toContain('What is X?');
      expect(prompt).toContain('[1] Wiki');
      expect(prompt).toContain('[2] Blog');
      // The instruction explicitly tells the model to cite.
      expect(prompt.toLowerCase()).toMatch(/cite|reference/);
    });

    it('handles a question with no sources gracefully', () => {
      const prompt = formatAnswerPrompt('Unknown?', []);
      expect(prompt).toContain('Unknown?');
      expect(prompt.toLowerCase()).toMatch(/no sources|could not find/);
    });
  });
});
