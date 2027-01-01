import { defineConfig, type UserManifest } from 'wxt'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  modules: ['@wxt-dev/module-react', '@extport/wxt'],
  extport: {
    extension: 'ext_IgcDtPlldtImMnyz7ykw',
    analytics: true,
    safari: {
      appCategory: 'public.app-category.productivity',
      bundleIdentifier: 'com.rxliuli.feed-filter-for-twitter',
      developmentTeam: 'N2X78TUUFG',
      openProject: true,
    },
  },
  vite: () => ({
    plugins: [tailwindcss()] as any,
    resolve: {
      alias: [{ find: '@', replacement: __dirname }],
    },
  }),
  manifestVersion: 3,
  manifest: (env) => {
    const manifest: UserManifest = {
      name: 'Twitter Filter: AI Feed Filter for X & More',
      description:
        'AI topic filtering and custom rules for your social feeds. Collapse, hide, or auto-block noise locally.',
      permissions: ['storage', 'contextMenus'],
      host_permissions: ['<all_urls>'],
      author: {
        email: 'rxliuli@gmail.com',
      },
      action: {
        default_icon: {
          '16': 'icon/16.png',
          '32': 'icon/32.png',
          '48': 'icon/48.png',
          '96': 'icon/96.png',
          '128': 'icon/128.png',
        },
      },
      homepage_url: 'https://store.rxliuli.com/extensions/twitter-filter/',
    }
    if (env.browser === 'firefox') {
      manifest.browser_specific_settings = {
        gecko: {
          id: 'feed-filter-for-twitter@rxliuli.com',
          data_collection_permissions: {
            required: ['none'],
            optional: ['websiteContent'],
          },
        },
        // Empty = compatible with Firefox for Android at AMO's default
        // minimum — compatibility is a property of the build, not a
        // submission-time checkbox.
        gecko_android: {},
      }
      // https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/author
      // @ts-expect-error
      manifest.author = 'rxliuli'
    } else if (env.browser === 'safari') {
      manifest.name = 'AI Feed Filter'
    } else {
      manifest.permissions!.push('sidePanel')
    }
    return manifest
  },
  webExt: {
    disabled: true,
  },
})
