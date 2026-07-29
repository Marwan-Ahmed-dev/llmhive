// Site-wide configuration
export const SITE = {
  name: 'llmhive',
  title: 'llmhive — the definitive free LLM aggregator',
  titleTemplate: '%s · llmhive',
  description:
    'One OpenAI-compatible endpoint. 36 free LLM providers. 472 free models. ~723B tokens/day. Smart routing, automatic fallbacks, and zero per-key juggling. Open source. Self-host in 60 seconds.',
  url: 'https://llmhive.dev',
  ogImage: '/og-default.png',
  locale: 'en-US',
  twitter: '@llmhive',
  github: 'https://github.com/Marwan-Ahmed-dev/llmhive',
  docs: 'https://github.com/Marwan-Ahmed-dev/llmhive#readme',
  version: '0.2.1',
  releaseDate: '2026-07-29',
  // Headlines used by the landing page
  tagline: 'One endpoint. Every free LLM. Zero juggling.',
  // Stats — update from the live catalog each release
  stats: {
    providers: 36,
    models: 472,
    tokensPerDay: '~723B',
    enabledFreeModels: 472,
  },
} as const;

export const NAV = {
  main: [
    { label: 'Features', href: '/features' },
    { label: 'Providers', href: '/providers' },
    { label: 'Pricing', href: '/pricing' },
    { label: 'Docs', href: '/docs' },
    { label: 'Open Source', href: '/open-source' },
  ],
  footer: [
    {
      title: 'Product',
      links: [
        { label: 'Features', href: '/features' },
        { label: 'Providers', href: '/providers' },
        { label: 'Pricing', href: '/pricing' },
        { label: 'Changelog', href: '/changelog' },
        { label: 'Roadmap', href: '/open-source#roadmap' },
      ],
    },
    {
      title: 'Resources',
      links: [
        { label: 'Documentation', href: '/docs' },
        { label: 'Quickstart', href: '/docs#quickstart' },
        { label: 'API Reference', href: '/docs#api-reference' },
        { label: 'GitHub', href: SITE.github },
        { label: 'Discord', href: 'https://discord.gg/llmhive' },
      ],
    },
    {
      title: 'Company',
      links: [
        { label: 'About', href: '/about' },
        { label: 'Blog', href: '/blog' },
        { label: 'Contact', href: 'mailto:hello@llmhive.dev' },
        { label: 'Brand', href: '/brand' },
      ],
    },
    {
      title: 'Legal',
      links: [
        { label: 'Terms of Service', href: '/legal/terms' },
        { label: 'Privacy Policy', href: '/legal/privacy' },
        { label: 'Acceptable Use', href: '/legal/acceptable-use' },
        { label: 'Provider ToS Review', href: '/legal/provider-tos' },
      ],
    },
  ],
} as const;
