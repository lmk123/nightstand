// Text drawn into the Chrome Web Store images, per store locale. The store
// listing itself (description, privacy answers) is in the .md files next to
// this one. Unlike the manifest, store pages say plainly what Nightstand does:
// the store's policies require it.

export const LOCALES = ['en', 'zh_CN', 'zh_TW', 'ja'] as const
export type Locale = (typeof LOCALES)[number]

export type ShotName = 'decoy' | 'vault' | 'history' | 'cover' | 'notice'

export interface Caption {
  /** `\n` marks a line break (Chinese and Japanese have no spaces to balance lines on). */
  title: string
  body: string
}

export interface Site {
  host: string
  title: string
  emoji: string
}

/** A page of a saved site, visited for the History screenshot. */
export interface Visit {
  host: string
  path: string
  title: string
}

interface Copy {
  tagline: string
  /** Store screenshots, in the order they are uploaded. The store takes at most 5 per locale. */
  shots: [ShotName, Caption][]
  /** Quick Links shown while locked. */
  links: Site[]
  /** Saved sites in the encrypted list. */
  saved: Site[]
  /** History, newest first (each one visited further back, see `HISTORY_AGO` in assets.store.ts). Hosts are from `saved`. */
  history: Visit[]
}

export const COPY: Record<Locale, Copy> = {
  en: {
    tagline: 'Make your address bar forget certain sites',
    shots: [
      [
        'decoy',
        {
          title: 'Looks like an ordinary Quick Links launcher',
          body: "Click the icon and that's all anyone sees. Type your passphrase into the filter box and press Enter to unlock."
        }
      ],
      [
        'vault',
        {
          title: 'Your sites, in an encrypted list',
          body: 'Their browsing history is deleted after every visit, so the address bar stops suggesting them.'
        }
      ],
      [
        'history',
        {
          title: 'Their history stays with you, not the browser',
          body: "Pages you open on your saved sites are listed under History: encrypted, kept for 90 days, never in the browser's own history."
        }
      ],
      [
        'cover',
        {
          title: 'Covered until you choose to show it',
          body: "Turn on enhanced mode, and a saved site opens covered and muted, under a plain tab title. Move the mouse off it, switch tabs or leave it for a minute, and it's covered again."
        }
      ],
      [
        'notice',
        {
          title: 'See what moves before you save',
          body: 'Saving a site moves the history and bookmarks it already has out of the browser and into Nightstand. You see how many first.'
        }
      ]
    ],
    links: [
      {host: 'news.example', title: 'News', emoji: '📰'},
      {host: 'weather.example', title: 'Weather', emoji: '⛅'},
      {host: 'calendar.example', title: 'Calendar', emoji: '📅'},
      {host: 'mail.example', title: 'Mail', emoji: '✉️'},
      {host: 'docs.example', title: 'Docs', emoji: '📝'},
      {host: 'maps.example', title: 'Maps', emoji: '🗺️'},
      {host: 'translate.example', title: 'Translate', emoji: '🌐'},
      {host: 'music.example', title: 'Music', emoji: '🎧'}
    ],
    saved: [
      {host: 'gifts.example', title: 'Birthday gift ideas for Mom', emoji: '🎁'},
      {host: 'homes.example', title: 'Apartment listings', emoji: '🏠'},
      {host: 'party.example', title: 'Surprise party planning', emoji: '🎉'},
      {host: 'clinic.example', title: 'Health checkup results', emoji: '🩺'},
      {host: 'rings.example', title: 'Engagement rings', emoji: '💍'},
      {host: 'jobs.example', title: 'Job openings', emoji: '💼'}
    ],
    history: [
      {host: 'homes.example', path: '/listings/riverside-2br', title: '2-bedroom by the river · Apartment listings'},
      {host: 'rings.example', path: '/oval-solitaire', title: 'Oval solitaire in platinum · Engagement rings'},
      {host: 'gifts.example', path: '/garden', title: 'Gardening gifts · Birthday gift ideas for Mom'},
      {host: 'jobs.example', path: '/openings/3', title: 'Senior product designer · Job openings'},
      {host: 'party.example', path: '/guests', title: 'Guest list · Surprise party planning'},
      {host: 'clinic.example', path: '/results/2026-11', title: 'November blood test · Health checkup results'},
      {host: 'homes.example', path: '/listings/old-town-studio', title: 'Studio in the old town · Apartment listings'}
    ]
  },
  zh_CN: {
    tagline: '让地址栏忘掉某些网站',
    shots: [
      [
        'decoy',
        {
          title: '看起来只是一个\n普通的快捷链接工具',
          body: '别人点开图标，看到的就只有这些。在筛选框里输入口令、按回车，才会解锁。'
        }
      ],
      [
        'vault',
        {
          title: '你的网站，\n存在加密列表里',
          body: '每次访问后自动删除浏览记录，地址栏就不会再提示它们。'
        }
      ],
      [
        'history',
        {
          title: '浏览记录，\n只留在 Nightstand 里',
          body: '打开过的受保护网页都列在“历史”里：加密保存 90 天，不会出现在浏览器的历史记录中。'
        }
      ],
      [
        'cover',
        {
          title: '收藏的网站，\n先遮住再显示',
          body: '开启增强模式后，打开收藏的网站时页面被盖住、标签页静音，点“显示页面”才出现。鼠标移开、切换标签页或一分钟不操作，又会重新遮住。'
        }
      ],
      [
        'notice',
        {
          title: '保存之前，\n先看清要移走什么',
          body: '保存网站时，它已有的浏览记录和书签会从浏览器移进 Nightstand，移走之前先告诉你有多少。'
        }
      ]
    ],
    links: [
      {host: 'news.example', title: '新闻', emoji: '📰'},
      {host: 'weather.example', title: '天气', emoji: '⛅'},
      {host: 'calendar.example', title: '日历', emoji: '📅'},
      {host: 'mail.example', title: '邮箱', emoji: '✉️'},
      {host: 'docs.example', title: '文档', emoji: '📝'},
      {host: 'maps.example', title: '地图', emoji: '🗺️'},
      {host: 'translate.example', title: '翻译', emoji: '🌐'},
      {host: 'music.example', title: '音乐', emoji: '🎧'}
    ],
    saved: [
      {host: 'gifts.example', title: '给妈妈的生日礼物', emoji: '🎁'},
      {host: 'homes.example', title: '租房信息', emoji: '🏠'},
      {host: 'party.example', title: '惊喜派对筹备', emoji: '🎉'},
      {host: 'clinic.example', title: '体检报告', emoji: '🩺'},
      {host: 'rings.example', title: '求婚戒指', emoji: '💍'},
      {host: 'jobs.example', title: '招聘机会', emoji: '💼'}
    ],
    history: [
      {host: 'homes.example', path: '/listings/riverside-2br', title: '江边两居室 · 租房信息'},
      {host: 'rings.example', path: '/oval-solitaire', title: '椭圆形单钻铂金戒指 · 求婚戒指'},
      {host: 'gifts.example', path: '/garden', title: '园艺礼物 · 给妈妈的生日礼物'},
      {host: 'jobs.example', path: '/openings/3', title: '高级产品设计师 · 招聘机会'},
      {host: 'party.example', path: '/guests', title: '宾客名单 · 惊喜派对筹备'},
      {host: 'clinic.example', path: '/results/2026-11', title: '11 月血液检查 · 体检报告'},
      {host: 'homes.example', path: '/listings/old-town-studio', title: '老城区一居室 · 租房信息'}
    ]
  },
  zh_TW: {
    tagline: '讓網址列忘掉某些網站',
    shots: [
      [
        'decoy',
        {
          title: '看起來只是一個\n普通的快速連結工具',
          body: '別人點開圖示，看到的就只有這些。在篩選框裡輸入密語、按 Enter，才會解鎖。'
        }
      ],
      [
        'vault',
        {
          title: '你的網站，\n存在加密清單裡',
          body: '每次造訪後自動刪除瀏覽記錄，網址列就不會再建議它們。'
        }
      ],
      [
        'history',
        {
          title: '瀏覽記錄，\n只留在 Nightstand 裡',
          body: '開過的受保護網頁都列在「歷史」裡：加密保存 90 天，不會出現在瀏覽器的歷史記錄中。'
        }
      ],
      [
        'cover',
        {
          title: '收藏的網站，\n先遮住再顯示',
          body: '開啟增強模式後，打開收藏的網站時頁面會被蓋住、分頁靜音，按「顯示頁面」才會出現。滑鼠移開、切換分頁或一分鐘沒有操作，又會重新遮住。'
        }
      ],
      [
        'notice',
        {
          title: '儲存之前，\n先看清要移走什麼',
          body: '儲存網站時，它既有的瀏覽記錄和書籤會從瀏覽器移進 Nightstand，移走之前先告訴你有多少。'
        }
      ]
    ],
    links: [
      {host: 'news.example', title: '新聞', emoji: '📰'},
      {host: 'weather.example', title: '天氣', emoji: '⛅'},
      {host: 'calendar.example', title: '日曆', emoji: '📅'},
      {host: 'mail.example', title: '郵件', emoji: '✉️'},
      {host: 'docs.example', title: '文件', emoji: '📝'},
      {host: 'maps.example', title: '地圖', emoji: '🗺️'},
      {host: 'translate.example', title: '翻譯', emoji: '🌐'},
      {host: 'music.example', title: '音樂', emoji: '🎧'}
    ],
    saved: [
      {host: 'gifts.example', title: '給媽媽的生日禮物', emoji: '🎁'},
      {host: 'homes.example', title: '租屋資訊', emoji: '🏠'},
      {host: 'party.example', title: '驚喜派對籌備', emoji: '🎉'},
      {host: 'clinic.example', title: '健康檢查報告', emoji: '🩺'},
      {host: 'rings.example', title: '求婚戒指', emoji: '💍'},
      {host: 'jobs.example', title: '職缺機會', emoji: '💼'}
    ],
    history: [
      {host: 'homes.example', path: '/listings/riverside-2br', title: '河畔兩房 · 租屋資訊'},
      {host: 'rings.example', path: '/oval-solitaire', title: '橢圓形單鑽鉑金戒指 · 求婚戒指'},
      {host: 'gifts.example', path: '/garden', title: '園藝禮物 · 給媽媽的生日禮物'},
      {host: 'jobs.example', path: '/openings/3', title: '資深產品設計師 · 職缺機會'},
      {host: 'party.example', path: '/guests', title: '賓客名單 · 驚喜派對籌備'},
      {host: 'clinic.example', path: '/results/2026-11', title: '11 月血液檢查 · 健康檢查報告'},
      {host: 'homes.example', path: '/listings/old-town-studio', title: '老城區套房 · 租屋資訊'}
    ]
  },
  ja: {
    tagline: 'アドレスバーに、特定のサイトを忘れさせる',
    shots: [
      [
        'decoy',
        {
          title: '見た目は\nふつうのクイックリンク',
          body: 'アイコンをクリックしても、見えるのはこれだけ。絞り込み欄にパスフレーズを入力して Enter キーを押すと、ロックが解除されます。'
        }
      ],
      [
        'vault',
        {
          title: 'あなたのサイトは\n暗号化されたリストに',
          body: 'アクセスするたびに閲覧履歴が削除されるので、アドレスバーに候補として出てこなくなります。'
        }
      ],
      [
        'history',
        {
          title: '履歴は\nNightstand の中だけに',
          body: '保存したサイトで開いたページは「履歴」に並びます。暗号化して 90 日間保存し、ブラウザの履歴には残りません。'
        }
      ],
      [
        'cover',
        {
          title: '表示すると決めるまで\n覆っておく',
          body: '強化モードをオンにすると、保存したサイトは覆われてミュートされた状態で、目立たないタブタイトルのまま開きます。マウスをページの外に動かしたり、タブを切り替えたり、1 分間操作しなかったりすると、再び覆われます。'
        }
      ],
      [
        'notice',
        {
          title: '保存する前に、\n移すものを確認',
          body: 'サイトを保存すると、既存の閲覧履歴とブックマークがブラウザから Nightstand に移ります。その数を先に表示します。'
        }
      ]
    ],
    links: [
      {host: 'news.example', title: 'ニュース', emoji: '📰'},
      {host: 'weather.example', title: '天気', emoji: '⛅'},
      {host: 'calendar.example', title: 'カレンダー', emoji: '📅'},
      {host: 'mail.example', title: 'メール', emoji: '✉️'},
      {host: 'docs.example', title: 'ドキュメント', emoji: '📝'},
      {host: 'maps.example', title: '地図', emoji: '🗺️'},
      {host: 'translate.example', title: '翻訳', emoji: '🌐'},
      {host: 'music.example', title: '音楽', emoji: '🎧'}
    ],
    saved: [
      {host: 'gifts.example', title: '母の誕生日プレゼント候補', emoji: '🎁'},
      {host: 'homes.example', title: '賃貸物件情報', emoji: '🏠'},
      {host: 'party.example', title: 'サプライズパーティーの準備', emoji: '🎉'},
      {host: 'clinic.example', title: '健康診断の結果', emoji: '🩺'},
      {host: 'rings.example', title: '婚約指輪', emoji: '💍'},
      {host: 'jobs.example', title: '求人情報', emoji: '💼'}
    ],
    history: [
      {host: 'homes.example', path: '/listings/riverside-2br', title: '川沿いの 2LDK · 賃貸物件情報'},
      {host: 'rings.example', path: '/oval-solitaire', title: 'オーバル一粒ダイヤ プラチナ · 婚約指輪'},
      {host: 'gifts.example', path: '/garden', title: 'ガーデニングギフト · 母の誕生日プレゼント候補'},
      {host: 'jobs.example', path: '/openings/3', title: 'シニアプロダクトデザイナー · 求人情報'},
      {host: 'party.example', path: '/guests', title: '招待客リスト · サプライズパーティーの準備'},
      {host: 'clinic.example', path: '/results/2026-11', title: '11 月の血液検査 · 健康診断の結果'},
      {host: 'homes.example', path: '/listings/old-town-studio', title: '旧市街のワンルーム · 賃貸物件情報'}
    ]
  }
}
