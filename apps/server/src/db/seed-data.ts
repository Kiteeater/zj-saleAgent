import type { KnowledgeVault, SourceMaterialType } from "@cangting/shared";

export const CANGTING_BACKGROUND = `「沧汀水下科技」做水下机器人的研发、生产和销售，客户包括高校科研团队、水利和桥梁业主，以及帮业主供货和做服务的代理公司。公司既卖标准设备，也接定制项目和服务。

主推产品「汐眼 S2」：
- 类型：带缆水下观察机器人
- 标准包：主机、控制端、照明、可见光相机（支持录像、拍照、回看）
- 选配项：图像声呐、特定相机、定位附件、定制工具（按项目需要加配）
- 科研开发：高校科研客户可申请开发资料，具体开放哪些数据以对应配置的接口清单为准

内部规矩：
1. 借测与现场演示：销售可以先登记，样机和出差人员由【工程团队】统一排期，销售不能私自定进场日期。
2. 定制接口与定制工具（比如特殊机械爪、水下清理、定制时间戳导出）：必须由【研发团队】先评估能不能做、多少钱，销售不能提前承诺功能或保证清干净。
3. 报价与商务：涉及分项单价、差旅费用，或者代理和业主分开报价时，要先跟【商务团队】确认；对代理说的话和跟业主说的话严格分开，不串话、不泄密。`;

export interface SeedMaterial {
  id: string;
  type: SourceMaterialType;
  title: string;
  sourceAuthor: string;
  recordedAt: string;
  content: string;
  sortOrder: number;
}

export const SCENE_C_PROJECT = {
  id: "scene-c-yanhu",
  code: "CT-26114",
  name: "砚湖大坝水下检查及进水口杂物清理",
  sceneTag: "场景 C · 水库大坝检查与杂物清理",
  ownerOrg: "砚湖水库运行中心",
  channelOrg: "沅砺工程服务有限公司",
  salesRep: "林可",
  companyBackground: CANGTING_BACKGROUND,
  currentStage: "需求摸底",
  estimatedAmount: "16 万元（贺工口头估算）",
};

export const SCENE_C_MATERIALS: SeedMaterial[] = [
  {
    id: "mat-c-card",
    type: "project_card",
    title: "原项目卡（CT-26114）",
    sourceAuthor: "沧汀销售系统",
    recordedAt: "2026-12-15",
    sortOrder: 1,
    content: `沧汀销售系统 / 渠道跟进 CT-26114
最后保存 2026-12-15 经办 林可

项目：砚湖大坝水下检查及进水口杂物清理
业主单位：砚湖水库运行中心 邱主任、吕师傅（运行班）
代理单位：沅砺工程服务有限公司 贺旭（工程部）
阶段：需求摸底
预估金额：16 万元（贺工口头估算）

跟进记录：
12/09 贺工说水库要看一下坝面，进水口那边还缠了些旧网和塑料袋，问能不能一次做完。他们跟水库有个维修框架，想按次结算。
12/15 贺工约了运行中心，下周二下午过去。他可能赶不回来，到时打电话。让我带段机械爪抓东西的视频，说他们有人在展会上看过。`,
  },
  {
    id: "mat-c-transcript",
    type: "transcript",
    title: "现场录音转写（砚湖-运行楼）",
    sourceAuthor: "随身录音自动转写",
    recordedAt: "2026-12-22 15:18",
    sortOrder: 2,
    content: `备忘录自动转写 砚湖-运行楼 2026.12.22 15:18 普通话 [合并相邻发言：开]
本段有免提电话及对讲机串音

00:00:00 发言人A 行行，我在二楼，你上来不用，那个她已经在这里了。那个是咱们值班的电话，尾号六三的不要往那个上面回。吕师傅，坐。
00:00:19 发言人B 您好，林可。前面我来路上贺工说咱们今天主要想看那个捞，捞水草？我带了一个那个夹、[桌面摩擦]，您稍等啊我这个不是这根线。哦我包里有个转的。
00:00:36 发言人A 不是水草啊，老吕你把那个，前天晚上你们发群里的发给她，别发那个大群里。哎，我刚刚还看见在这。你那个手机好点。
00:00:51 发言人C 上头漂的东西我们有人啊，各位，我们那船上周来两回了。是那个下头，你在上面你看现在也看不见，反正跟一床被子一样，打在栏屋山外头，是个网，网还是袋子这个我就不晓得了哈。
00:01:12 发言人B 拦污栅哈。大概是多深，我看贺工跟我发了一个十六……
00:01:16 发言人C 十六米？哪有，你说的是不是那年放水那个，那个是……等下我问一下。
00:01:21 发言人A [打断] 不是不是，别在这儿蒙。他问那个是你们上回那个单子算的钱？林工你看看他发你什么了。
00:01:33 发言人B 诶他说两个事情一起他估了十六个，没说是米啊我跟着问乱了，哈哈。
00:01:43 发言人A 我都没听过十六万。还有那个你先听我讲完哈，我们这次一个就是坝，迎水面那段。原来的片我们有一套，有几个接缝的地方，想再看一下，现在有没有变。这个事情我好跟上面说，是计划里就有的。清那一坨东西它是上周，上周几你们发现的？
00:02:10 发言人C 早发现了，上周是又看见了。[对讲机] 收到收到。哎小方点一下右边那个，那个才是今年。那个露出来的是旧的绳子。不是，那一团是不是渔网我也没跟你说一定是渔网。
00:02:34 发言人B 那这两个事情是同一笔？就是周边检查然后这个如果顺手可以抓，抓完一起给你们一个……
00:02:42 发言人A 哎，检查是检查，清是清。说句实话，看一眼你跟我讲能整我也不敢点头。我先要知道那是个什么，扯到哪里了。你写一下要些什么给我，比方说要我们提供哪一年的资料，谁到场。别给我写一堆你们自己那个介绍，那个贺工给我转了两份了。
00:03:02 发言人C 电源在后面，你把那个柜门推一下。哦开了开了。这个爪爪好小嘛。
00:03:09 发言人B [视频外放] 今天我们在水池中…… [重叠] 这个是我们测试那边自己拍的，矿泉水瓶，那个是剪过的。今天带的是演示的一个不是实际在水库的。这个是可选的，具体要不要配，然后你们那个东西……啊贺工来了，电话来了。
00:03:32 发言人B 喂？喂。可以听见了。开着外放啊，邱主任也在。
00:03:42 发言人D ……我提一下啊，我就说那个打个总的呗。你加上去也没有多少钱。咱这边跟他们有个框架，按次数走方便。那个到周四，那个就是，前面你给我的七号的那个表……
00:03:58 发言人B [插话] 贺工你说的是桥的呀！这个是库里面。你们一会儿那个你单聊我。你现在是要两项写一起？
00:04:11 发言人D 你先各自写一个多少钱，底下再一共，能做你们做，不能做就叫人过来，反正我来对他们嘛。小林你们上回展上不是还搬砖了么。
00:04:25 发言人A 贺总我邱啊。你先停一停。咱那框架是维修那边，我们查坝子走的哪一个还不一定，这个话我不能在这儿说是你们接了。先写检查能给我什么，再有旁边那个，我们要看清楚。你别让人家先写保证清干净。
00:04:47 发言人D 行行。那小林你那个周四把东西那个……[断音] 周五午饭，周五下午就不在了。喂？喂？
00:05:01 发言人C 他听不见了。刚才那个表，我看一下哈，里面没写要那个全，什么全景的，目前只要能跟我之前那几个点，那个每个点上次长什么样，这次长什么样。不一定说有问题了哦，是人家来查，我要翻得到的。
00:05:24 发言人B 还是麻烦您发一下旧照片，看有没有位置标的。那一坨东西的照片我也要一下。那个你们下礼拜开会？
00:05:37 发言人A 这礼拜四是我们自己调班开短会。你把要资料的东西先发，现在口头讲的他出了门就都还给我了。我会前给他们分一下。方案价格往后放。缺什么，哪几张图，别要我整套图纸搬过来，带不走。
00:05:54 发言人B 没问题，明天下午我列个清单发您，吕师傅这边我们加一个。清东西我得去找我们做工具的，看一下人家有没有做过这个，不敢说啊。要不咱们先说个时间，我也好看看谁能来？
00:06:08 发言人A [有人敲门] 小赵你那个钥匙先给我。时间啊？过完节，等你发我东西我再看。你说哪个节？
00:06:20 发言人C 我这片发不出去啊，那个是平板里面的。我叫小方给你弄一个去掉那几行字的。你要看上次的在资料室看吧，他们不准外发整套的。
00:06:35 发言人B 行。还有那个照片……[拖凳子] 我这个投屏怎么关？你们别走，我屏还在上面呢。`,
  },
  {
    id: "mat-c-note",
    type: "field_note",
    title: "林可手机随记（拜访后）",
    sourceAuthor: "林可手机便签",
    recordedAt: "2026-12-22 16:39",
    sortOrder: 3,
    content: `12 月 22 日 16:39 手机便签

砚湖，坝上那几条接缝，老吕要跟上次的照片对着看
旧照片标位置了没？
明天下午发邱主任，要哪几张图，谁到场。公司介绍别发了
进水口那团东西，网还是袋子？水深没问到
夹瓶子那个爪子能用吗，找研发问下
16万邱主任都没听过
周四的会要我去吗？贺工说的7号表，是桥上那张？`,
  },
  {
    id: "mat-c-wechat-qiu",
    type: "wechat_chat",
    title: "微信聊天｜邱主任（砚湖水库运行中心）",
    sourceAuthor: "微信 · 邱主任",
    recordedAt: "2026-12-22 17:09 - 17:18",
    sortOrder: 4,
    content: `17:09 邱主任：小林，明天下午那个单子你直接发我，我好分给他们几个去找
17:10 邱主任：周四我们交接班碰一下，你不用专门跑过来
17:13 林可：好的邱主任。上次拍接缝那几张，方便让吕师傅先发我看看吗？
17:18 邱主任：那套片子在资料室，你们来的时候我让人开门。整套不能往外发`,
  },
  {
    id: "mat-c-wechat-he",
    type: "wechat_chat",
    title: "微信聊天｜贺旭（沅砺工程）",
    sourceAuthor: "微信 · 贺旭",
    recordedAt: "2026-12-22 17:31 - 17:42",
    sortOrder: 5,
    content: `17:31 贺旭：小林，周五中午前能不能先给个大概的数？我下午得出去
17:32 贺旭：清东西那项实在估不了就先空着
17:33 贺旭：还有望桐7号墩那张表，许工说打出来最右边一列没了，你调一下再发我个 PDF 吧
17:42 林可：好，我看下。砚湖你们之前那个维修框架，具体能做哪些有清单吗？`,
  },
];

export const SCENE_C_INITIAL_VAULT: KnowledgeVault = {
  truthReconciliation: {
    summary:
      "原先项目卡写“16 万打包检查+清杂物”不作数：邱主任根本没听过 16 万，明确要把“大坝接缝检查”和“拦污栅清杂物”分开处理，也没定走沅砺的维修框架。当务之急是周三下午先把精简资料清单发给邱主任，同时找研发确认机械爪能不能清缠绕物。",
    projectStage: "先核实需求，暂不报价",
    budgetStatus: "16 万只是代理贺旭口头估的，业主没认；后面要按“检查”和“清理（先空着）”分开算",
    timelineOverview:
      "12/23（周三）下午发邱主任清单 → 12/24（周四）水库内部短会（林可不用去）→ 12/25（周五）中午前给贺旭分项估价 → 元旦节后再定进场时间",
    conflicts: [
      {
        id: "conf-budget-16w",
        field: "预估金额（16 万元）",
        oldValue: "预估 16 万元（原项目卡记的是贺工口头估算）",
        newValue: "邱主任当场说“没听过十六万”，并要求“方案价格往后放”",
        severity: "high",
        explanation: "代理和业主两边对预算完全没对齐，给业主发消息绝不能提 16 万，也别硬推报价。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "我都没听过十六万。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:01:43",
          },
          {
            materialId: "mat-c-note",
            materialTitle: "林可手机随记（拜访后）",
            quote: "16万邱主任都没听过",
          },
        ],
      },
      {
        id: "conf-scope-split",
        field: "项目范围与结算方式",
        oldValue: "检查和清杂物打包一次做完，走沅砺现有维修框架按次结算",
        newValue: "邱主任叫停打包：“检查是检查，清是清”，查坝子不一定走维修框架，也没定由沅砺来接",
        severity: "high",
        explanation:
          "大坝接缝检查是计划里本来就有的，清杂物风险大要先看清情况，两件事必须分开推进。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "哎，检查是检查，清是清。说句实话，看一眼你跟我讲能整我也不敢点头。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:02:42",
          },
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote:
              "咱那框架是维修那边，我们查坝子走的哪一个还不一定，这个话我不能在这儿说是你们接了。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:04:25",
          },
        ],
      },
      {
        id: "conf-debris-type",
        field: "进水口杂物到底是什么",
        oldValue: "贺工之前说的是“捞水草”或“旧网和塑料袋”",
        newValue:
          "不是水面漂的水草（上周船清过两回），是水下拦污栅外侧“像一床被子一样”的一团缠绕物（露旧绳，是不是渔网或袋子还没确定）",
        severity: "high",
        explanation: "水下缠绕物比水面捞漂浮物难处理得多，机械爪能不能用、会不会缠桨都要重新评估。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote:
              "不是水草啊……是那个下头，你在上面你看现在也看不见，反正跟一床被子一样，打在栏屋山外头，是个网，网还是袋子这个我就不晓得了哈。",
            speaker: "吕师傅（发言人C）",
            timestamp: "00:00:51",
          },
        ],
      },
      {
        id: "conf-thursday-meeting",
        field: "周四短会去不去",
        oldValue: "手机随记还拿不准“周四的会要我去吗？”",
        newValue:
          "邱主任微信已经说清楚：周四是水库内部交接班短会，林可不用去，周三下午把清单发他就够了",
        severity: "medium",
        explanation: "最新微信已经给了准信，不用白跑一趟。",
        evidence: [
          {
            materialId: "mat-c-wechat-qiu",
            materialTitle: "微信聊天｜邱主任（砚湖水库运行中心）",
            quote: "周四我们交接班碰一下，你不用专门跑过来",
            speaker: "邱主任",
            timestamp: "17:10",
          },
        ],
      },
    ],
    crossProjectNoise: [
      {
        id: "noise-wangtong-p07",
        title: "望桐桥 7 号墩巡查表 PDF 排版修复",
        relatedProject: "北洄河跨河桥梁水下巡查（CT-26110）",
        actionNote:
          "贺旭在电话和微信里两次夹带桥梁项目的催办：许工说打印出来最右边一列没了，调好后单独导出 PDF 发给贺旭，千万别混进砚湖水库的资料里。",
        evidence: [
          {
            materialId: "mat-c-wechat-he",
            materialTitle: "微信聊天｜贺旭（沅砺工程）",
            quote: "还有望桐7号墩那张表，许工说打出来最右边一列没了，你调一下再发我个 PDF 吧",
            speaker: "贺旭",
            timestamp: "17:33",
          },
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "贺工你说的是桥的呀！这个是库里面。",
            speaker: "林可（发言人B）",
            timestamp: "00:03:58",
          },
        ],
      },
    ],
  },
  stakeholderProtocol: {
    stakeholders: [
      {
        id: "st-qiu",
        name: "邱主任",
        speakerAlias: "发言人A",
        org: "砚湖水库运行中心（业主）",
        roleType: "owner_decision",
        stance: "说话实在、讲规矩也守保密要求，反感代理私自打包和拍胸脯乱承诺",
        coreConcerns: [
          "迎水面大坝接缝检查（计划内的事，要能跟上次照片一一对上）",
          "拦污栅杂物先看清楚是什么、缠在哪，拒绝提前承诺“保证清干净”",
          "周三下午前拿到精简资料与人员配合清单，方便周四内部短会派活",
        ],
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "先写检查能给我什么，再有旁边那个，我们要看清楚。你别让人家先写保证清干净。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:04:25",
          },
        ],
      },
      {
        id: "st-lv",
        name: "吕师傅（老吕）",
        speakerAlias: "发言人C",
        org: "砚湖水库运行中心·运行班（业主一线）",
        roleType: "owner_ops",
        stance: "看重实用好查，对演示视频里的小机械爪明显不放心",
        coreConcerns: [
          "不需要花哨全景，只要能和上次那几个接缝点位一一对比，上面来查能翻出来就行",
          "觉得夹矿泉水瓶的爪子太小，水下那一大团东西怕搞不定",
          "可以让小方把平板照片去掉字发过来，但历史旧照片只能去资料室看",
        ],
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote:
              "这个爪爪好小嘛……目前只要能跟我之前那几个点，那个每个点上次长什么样，这次长什么样。",
            speaker: "吕师傅（发言人C）",
            timestamp: "00:03:02 / 00:05:01",
          },
        ],
      },
      {
        id: "st-he",
        name: "贺旭（贺工）",
        speakerAlias: "发言人D（电话外放）",
        org: "沅砺工程服务有限公司（代理）",
        roleType: "channel_partner",
        stance: "想快点拿到报价、借维修框架打包促成，但对水库现场实情和邱主任态度摸得不准",
        coreConcerns: [
          "周五中午前拿到大概的分项报价（清杂物估不准可以先空着）",
          "希望先分开列价再写个总计，方便他对接",
          "顺手催望桐桥 7 号墩表格 PDF 修复",
        ],
        evidence: [
          {
            materialId: "mat-c-wechat-he",
            materialTitle: "微信聊天｜贺旭（沅砺工程）",
            quote:
              "小林，周五中午前能不能先给个大概的数？我下午得出去。清东西那项实在估不了就先空着",
            speaker: "贺旭",
            timestamp: "17:31",
          },
        ],
      },
    ],
    communicationRedlines: [
      {
        id: "red-no-16w-owner",
        targetAudience: "owner",
        rule: "跟业主沟通绝不能提“16 万元”，也不要提打包报价或默认走维修框架",
        mustNotMention: ["16万", "十六万", "维修框架打包", "按次结算"],
        mustDo: ["只聊前期要什么资料、需要谁配合，方案和价格往后放"],
        reason:
          "邱主任根本没听过 16 万，也没定走不走沅砺维修框架，乱提价容易把业主惹毛、害代理背锅。",
        severity: "critical",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "我都没听过十六万……方案价格往后放。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:01:43 / 00:05:37",
          },
        ],
      },
      {
        id: "red-no-company-intro",
        targetAudience: "owner",
        rule: "发给邱主任的材料别再塞沧汀公司介绍或宣传册",
        mustNotMention: ["公司介绍", "企业简介", "产品彩页"],
        mustDo: ["清单越精简越好，只写要哪几年的资料、哪几张图、谁到场"],
        reason: "贺工已经转过两份公司介绍了，邱主任当场提醒别再发一堆自我介绍。",
        severity: "critical",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "别给我写一堆你们自己那个介绍，那个贺工给我转了两份了。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:02:42",
          },
        ],
      },
      {
        id: "red-no-clean-promise",
        targetAudience: "all",
        rule: "绝不能口头或书面承诺“保证清干净”，也别拍胸脯说现有机械爪能清掉水下杂物",
        mustNotMention: ["保证清干净", "一定能清完", "一次顺手清完"],
        mustDo: ["说明清理得找研发评估，先下水拍清楚是什么、缠到哪"],
        reason: "定制工具不在 S2 标准包里，水深和杂物材质都还不清楚，邱主任也专门叮嘱别瞎保证。",
        severity: "critical",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "你别让人家先写保证清干净。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:04:25",
          },
        ],
      },
      {
        id: "red-classified-archive",
        targetAudience: "owner",
        rule: "不要让业主把整套历史接缝照片或图纸发微信或带走",
        mustNotMention: ["把整套图纸发我", "全套旧照片打包发微信"],
        mustDo: ["约好后面去资料室现场看，只请小方把杂物近照去掉字后发过来"],
        reason: "那套老片子存在资料室里，按规定整套不能外发。",
        severity: "critical",
        evidence: [
          {
            materialId: "mat-c-wechat-qiu",
            materialTitle: "微信聊天｜邱主任（砚湖水库运行中心）",
            quote: "那套片子在资料室，你们来的时候我让人开门。整套不能往外发",
            speaker: "邱主任",
            timestamp: "17:18",
          },
        ],
      },
      {
        id: "red-duty-phone-and-group",
        targetAudience: "owner",
        rule: "别回拨尾号 63 的值班电话；现场照片千万别往大群里发",
        mustNotMention: ["尾号63电话回拨", "发大群里"],
        mustDo: ["直接微信单发邱主任清单，跟吕师傅单独对接去字后的照片"],
        reason: "录音里专门交代尾号 63 是值班电话，照片不能往大群扩散。",
        severity: "high",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "那个是咱们值班的电话，尾号六三的不要往那个上面回……别发那个大群里。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:00:00 / 00:00:36",
          },
        ],
      },
    ],
  },
  techBoundary: {
    asrCorrections: [
      {
        wrongTerm: "栏屋山",
        correctTerm: "拦污栅",
        context: "水库进水口挡杂物的金属格栅，那团东西缠在拦污栅外侧水下。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "打在栏屋山外头……拦污栅哈。",
            speaker: "吕师傅 / 林可",
            timestamp: "00:00:51 - 00:01:12",
          },
        ],
      },
      {
        wrongTerm: "捞水草",
        correctTerm: "进水口拦污栅外侧水下大团缠绕杂物（疑似旧网/塑料袋/旧绳）",
        context: "贺工之前传话传歪了，业主当场澄清不是水面漂浮水草。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "前面我来路上贺工说咱们今天主要想看那个捞，捞水草？——不是水草啊",
            speaker: "林可 / 邱主任",
            timestamp: "00:00:19 - 00:00:36",
          },
        ],
      },
      {
        wrongTerm: "十六（米）",
        correctTerm: "16 万元（贺工口头估价）",
        context:
          "林可问水深时把贺工发的“十六”当成了 16 米，其实是贺工口头估的 16 万，真实水深还没问出来。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "他说两个事情一起他估了十六个，没说是米啊我跟着问乱了",
            speaker: "林可（发言人B）",
            timestamp: "00:01:33",
          },
        ],
      },
    ],
    capabilityItems: [
      {
        id: "cap-dam-joint-inspect",
        customerPhrase: "迎水面大坝几条接缝和上次照片逐点对照、能翻查",
        plainTranslation:
          "用水下机器人对着迎水面几个接缝点位拍照录像，按编号存好方便和旧照片对比，不用做花哨全景",
        boundaryStatus: "standard_s2",
        ownerDept: "标准交付 + 工程排期",
        explanation:
          "汐眼 S2 标准包（主机、控制端、照明、可见光相机）就能做常规水下拍摄观察；如果水浑看不清或者需要精准定位，再看情况配图像声呐或定位附件。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "目前只要能跟我之前那几个点，那个每个点上次长什么样，这次长什么样。",
            speaker: "吕师傅（发言人C）",
            timestamp: "00:05:01",
          },
        ],
      },
      {
        id: "cap-debris-claw",
        customerPhrase: "清理水下拦污栅外侧“像一床被子一样”的大团缠绕物（疑似渔网/袋子/旧绳）",
        plainTranslation: "水下大团缠绕物清理，远超演示视频里夹矿泉水瓶或搬砖的小爪子能力",
        boundaryStatus: "rd_evaluation",
        ownerDept: "研发团队（定制工具评估）",
        explanation:
          "定制工具必须找研发评估。水下的网和绳子很容易缠住推进器，演示爪太小抓力不够，绝对不能承诺清干净，先拍清楚再让研发评估。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote:
              "这个爪爪好小嘛……清东西我得去找我们做工具的，看一下人家有没有做过这个，不敢说啊。",
            speaker: "吕师傅 / 林可",
            timestamp: "00:03:02 / 00:05:54",
          },
        ],
      },
      {
        id: "cap-onsite-schedule",
        customerPhrase: "元旦过完节后的现场检查/演示排期",
        plainTranslation: "等业主定下时间窗口后，找工程团队排样机和出差人员",
        boundaryStatus: "engineering_schedule",
        ownerDept: "工程团队",
        explanation:
          "按公司规定，销售只能先登记需求，样机和人员由工程团队统一排期，不能提前定死进场日子。",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "时间啊？过完节，等你发我东西我再看。",
            speaker: "邱主任（发言人A）",
            timestamp: "00:06:08",
          },
        ],
      },
    ],
    missingParameters: [
      {
        id: "miss-water-depth",
        paramName: "进水口拦污栅及大坝接缝作业水深",
        whyCritical: "直接决定 S2 线缆长度、要不要配声呐和机械爪能不能下水，现场聊岔了没问出来",
        askWhom: "吕师傅 / 邱主任（写进周三清单）",
        blockingStep: "研发评估和大坝检查报价",
        evidence: [
          {
            materialId: "mat-c-note",
            materialTitle: "林可手机随记（拜访后）",
            quote: "进水口那团东西，网还是袋子？水深没问到",
          },
        ],
      },
      {
        id: "miss-debris-detail",
        paramName: "杂物材质、大小、缠绕情况和水流速度",
        whyCritical: "决定机械爪能不能清、机器人下水会不会被缠住",
        askWhom: "吕师傅（等小方发去字照片）+ 研发工具组",
        blockingStep: "研发评估能不能清、报价要不要留白",
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "是个网，网还是袋子这个我就不晓得了哈……露出来的是旧的绳子。",
            speaker: "吕师傅（发言人C）",
            timestamp: "00:00:51 / 00:02:10",
          },
        ],
      },
      {
        id: "miss-joint-markers",
        paramName: "历史接缝照片有没有标点位、一共有几个点",
        whyCritical: "决定现场要拍多少点、干几天活、要不要配水下定位",
        askWhom: "邱主任 / 吕师傅（资料室看或先报个数）",
        blockingStep: "算清大坝检查的工期和费用",
        evidence: [
          {
            materialId: "mat-c-note",
            materialTitle: "林可手机随记（拜访后）",
            quote: "砚湖，坝上那几条接缝，老吕要跟上次的照片对着看。旧照片标位置了没？",
          },
        ],
      },
      {
        id: "miss-framework-scope",
        paramName: "沅砺工程和水库“维修框架”具体包哪些内容",
        whyCritical: "邱主任说查坝子不一定走维修框架，得先弄清楚免得后面签合同走错路",
        askWhom: "贺旭（林可 17:42 微信已问，等回复）",
        blockingStep: "确定怎么签合同、跟谁结算",
        evidence: [
          {
            materialId: "mat-c-wechat-he",
            materialTitle: "微信聊天｜贺旭（沅砺工程）",
            quote: "砚湖你们之前那个维修框架，具体能做哪些有清单吗？",
            speaker: "林可",
            timestamp: "17:42",
          },
        ],
      },
    ],
  },
  actionRoadmap: {
    actions: [
      {
        id: "act-1-qiu-checklist",
        title: "给邱主任发精简版《资料与人员配合清单》",
        owner: "林可",
        targetParty: "邱主任（微信单发）",
        deadline: "12月23日（周三）下午",
        urgency: "urgent",
        category: "owner_delivery",
        details:
          "只写清楚：需要查哪几年的接缝记录、有几个点位、进水口大概水深和水质、现场需要谁配合（比如吕师傅和资料室开门人）。千万别带公司介绍、别提 16 万、别要整套旧照片外发。",
        completed: false,
        evidence: [
          {
            materialId: "mat-c-wechat-qiu",
            materialTitle: "微信聊天｜邱主任（砚湖水库运行中心）",
            quote: "小林，明天下午那个单子你直接发我，我好分给他们几个去找",
            speaker: "邱主任",
            timestamp: "17:09",
          },
        ],
      },
      {
        id: "act-2-rd-claw-eval",
        title: "找研发工具组确认机械爪能不能清拦污栅缠绕物",
        owner: "林可",
        targetParty: "沧汀研发团队（工具组）",
        deadline: "12月24日（周四）下班前",
        urgency: "urgent",
        category: "internal_align",
        details:
          "把现场情况讲清（拦污栅外水下一大团疑似旧网/袋子/绳子，等小方发照片和补水深），让研发给个准话：现有机械爪能不能干、是不是先拍清楚再谈定制，方便周五回贺旭。",
        completed: false,
        evidence: [
          {
            materialId: "mat-c-note",
            materialTitle: "林可手机随记（拜访后）",
            quote: "夹瓶子那个爪子能用吗，找研发问下",
          },
        ],
      },
      {
        id: "act-3-lv-photo",
        title: "加吕师傅微信，跟进小方去字后的杂物照片",
        owner: "林可",
        targetParty: "吕师傅 / 小方",
        deadline: "12月24日（周四）前",
        urgency: "high",
        category: "owner_delivery",
        details:
          "拿到去掉平板标注字的杂物近照后马上转给研发看，顺便问下作业水深大概多少。别往业主大群发。",
        completed: false,
        evidence: [
          {
            materialId: "mat-c-transcript",
            materialTitle: "现场录音转写（砚湖-运行楼）",
            quote: "我叫小方给你弄一个去掉那几行字的……吕师傅这边我们加一个。",
            speaker: "吕师傅 / 林可",
            timestamp: "00:06:20 / 00:05:54",
          },
        ],
      },
      {
        id: "act-4-he-estimate",
        title: "给贺旭发分项估价（检查项估个数，清理项先空着）并追问维修框架清单",
        owner: "林可",
        targetParty: "贺旭（沅砺工程）",
        deadline: "12月25日（周五）中午前",
        urgency: "high",
        dependsOn: "先等研发给结论、和商务对好数",
        category: "channel_sync",
        details:
          "赶在贺旭周五下午出门前回复：接缝检查给一个参考区间（注明点位和水深核实后再定正式价）；清杂物写明等研发评估和先下水看清，价格先空着；顺便再问下维修框架具体包哪些事。",
        completed: false,
        evidence: [
          {
            materialId: "mat-c-wechat-he",
            materialTitle: "微信聊天｜贺旭（沅砺工程）",
            quote:
              "小林，周五中午前能不能先给个大概的数？我下午得出去。清东西那项实在估不了就先空着",
            speaker: "贺旭",
            timestamp: "17:31",
          },
        ],
      },
      {
        id: "act-5-cross-wangtong",
        title: "【别的项目】修好望桐桥 7 号墩巡查表排版，转 PDF 单发贺旭",
        owner: "林可",
        targetParty: "贺旭（转许工 · CT-26110）",
        deadline: "12月23日 - 12月24日",
        urgency: "normal",
        category: "cross_project",
        details:
          "这是北洄河桥梁项目（CT-26110）的事，调下横向缩放别把最右边一列切掉，导出 PDF 单独发给贺旭，别跟砚湖混一块。",
        completed: false,
        evidence: [
          {
            materialId: "mat-c-wechat-he",
            materialTitle: "微信聊天｜贺旭（沅砺工程）",
            quote: "还有望桐7号墩那张表，许工说打出来最右边一列没了，你调一下再发我个 PDF 吧",
            speaker: "贺旭",
            timestamp: "17:33",
          },
        ],
      },
    ],
  },
  isolatedDrafts: {
    drafts: [
      {
        id: "draft-owner-qiu",
        audienceType: "owner",
        recipient: "邱主任（砚湖水库运行中心）",
        channel: "wechat",
        title: "发给邱主任的资料与人员配合清单（周三下午发）",
        purpose: "给邱主任周四内部短会派活用的精简清单，不提方案和报价。",
        content: `邱主任您好，按昨天聊的整理了一份前期准备清单，方便您明天内部短会分派。方案和价格等咱们把现场情况核清楚再往后放：

一、麻烦提前确认的几件事（不用外发整套资料，后面我们去资料室现场看就行）
1. 迎水面大坝接缝：这次要重点复查的接缝大概有几条？老照片上有没有标具体点位？
2. 进水口拦污栅和坝面环境：大概作业水深多少、水下能见度和水流怎么样？
3. 拦污栅外侧那团杂物：等吕师傅和小方方便时，单发一张去掉文字标注的局部近照，先让我们技术看看大概是什么样子（先看清，不瞎承诺）。

二、后面到现场需要配合的人
1. 运行班熟悉接缝位置和进水口情况的同事（比如吕师傅）1 位；
2. 资料室方便帮忙开门看老照片的同事 1 位。

具体时间按您说的，过完元旦等您方便再定，辛苦您协调！`,
        policyCheck: {
          passed: true,
          checkedRules: [
            "没提 16 万或打包报价",
            "没塞公司介绍",
            "没承诺“保证清干净”",
            "没要求外发整套资料室老照片",
            "没混进望桐桥 7 号墩",
          ],
          violationsFound: [],
          autoRevised: false,
        },
      },
      {
        id: "draft-channel-he",
        audienceType: "channel_partner",
        recipient: "贺旭（沅砺工程服务有限公司）",
        channel: "wechat",
        title: "发给贺工的分项估价说明和望桐桥回执（周五中午前发）",
        purpose: "按贺工要求分开给大概数、清理项先空着，顺便同步邱主任的态度并追问框架清单。",
        content: `贺工，赶在您周五下午出门前，先把砚湖这边的情况分项给您说一下：

1. 迎水面大坝接缝水下检查（分项大概数）：
属于常规水下定点复拍对比，具体报价得元旦节后确认接缝数量、水深和工期才能定准；现在我可以先按标准水下观察检查（含设备和工程人员差旅）给您一个参考区间，内部商务核完数字后周五中午前发您。

2. 进水口拦污栅杂物清理（这一项先空着）：
现场邱主任和吕师傅说水下缠的那团东西像旧网或袋子，水深、材质和缠绕情况都还没摸清。邱主任当场明确检查和清理分开走，不让提前承诺清干净。我已经把情况转给研发工具组评估，建议第一步先借着查坝把杂物拍清楚，再看要不要定制工具、算多少钱。

3. 另有两个事一起确认：
- 邱主任说查坝子不一定走维修框架，您方便时把之前那个维修框架能做哪些的清单发我看看，咱们好对齐怎么签；
- 您说的望桐桥 7 号墩那张表我单独处理了，调好最右边一列排版后转成 PDF 另发您，不跟砚湖混在一起。`,
        policyCheck: {
          passed: true,
          checkedRules: [
            "检查和清理拆开了，清理项先空着",
            "没承诺机械爪一定能清干净",
            "望桐桥 7 号墩单独分开处理",
            "追问了维修框架清单",
          ],
          violationsFound: [],
          autoRevised: false,
        },
      },
      {
        id: "draft-internal-rd",
        audienceType: "internal_rd",
        recipient: "沧汀研发团队（工具组）",
        channel: "wechat",
        title: "找研发评估：砚湖拦污栅水下缠绕物机械爪能不能清",
        purpose: "把水库现场实情同步给研发，确认现有选配爪子能不能用、有什么风险。",
        content: `项目：CT-26114 砚湖大坝水下检查及进水口杂物清理（水库业主 + 沅砺代理）
需要评估的事：进水口拦污栅外侧水下缠了一大团杂物，想确认 S2 选配机械爪能不能清，或者要不要定制工具。

目前摸到的现场情况：
- 杂物样子：不是水面水草，是在拦污栅外侧水下“像一床被子一样”的一团缠绕物，露着旧绳子，疑似渔网或大塑料袋（小方去掉字后会发局部近照过来）。
- 客户反应：运行班看了演示视频里夹矿泉水瓶的爪子，觉得太小；代理提过咱们展会搬砖的视频。
- 还没问出来的数：水深、水流速度、杂物具体材质和缠得多紧。

麻烦周四下班前帮我确认 3 件事（周五中午前要回代理）：
1. 现有 S2 选配机械爪碰上“水下渔网/绳子/塑料袋缠拦污栅”，是不是干不了或者很容易缠桨？
2. 如果先用 S2 标配相机下水拍清楚，后面研发评估定制方案还需要业主补哪些参数？
3. 迎水面大坝接缝逐点复拍，S2 标准包够不够用，需不需要预留图像声呐或定位附件？`,
        policyCheck: {
          passed: true,
          checkedRules: [
            "写清了已知情况和还没问出来的参数",
            "列清了需要研发回答的问题和截止时间",
            "符合内部评估流程",
          ],
          violationsFound: [],
          autoRevised: false,
        },
      },
    ],
  },
};

export type ProjectSeedRecord = Omit<typeof SCENE_C_PROJECT, "channelOrg"> & {
  channelOrg: string | null;
};

export interface CompanionProjectSeed {
  project: ProjectSeedRecord;
  materials: SeedMaterial[];
  vault: KnowledgeVault;
  welcomeMessage: string;
}

export function createEmptyKnowledgeVault(project: {
  name: string;
  code: string;
  ownerOrg: string;
  channelOrg: string | null;
  currentStage: string;
  estimatedAmount: string;
}): KnowledgeVault {
  return {
    truthReconciliation: {
      summary: `已建好「${project.name}（${project.code}）」项目档案。现在还没有拜访材料，把录音转写、表格或聊天记录发给助手，它会自动整理出重点、边界和待办。`,
      projectStage: project.currentStage,
      budgetStatus: project.estimatedAmount || "待确认",
      timelineOverview: "还没录入时间节点",
      conflicts: [],
      crossProjectNoise: [],
    },
    stakeholderProtocol: {
      stakeholders: [],
      communicationRedlines: [],
    },
    techBoundary: {
      asrCorrections: [],
      capabilityItems: [],
      missingParameters: [],
    },
    actionRoadmap: {
      actions: [],
    },
    isolatedDrafts: {
      drafts: [],
    },
  };
}

export const COMPANION_PROJECTS: CompanionProjectSeed[] = [
  {
    project: {
      id: "cross-ct-26110",
      code: "CT-26110",
      name: "北洄河望桐桥桥墩水下巡查",
      sceneTag: "场景 B · 桥梁巡查与影像索引表",
      ownerOrg: "北洄河桥梁管养处",
      channelOrg: "沅砺工程服务有限公司",
      salesRep: "林可",
      companyBackground: CANGTING_BACKGROUND,
      currentStage: "样表确认与排期核查",
      estimatedAmount: "6.8 万元（待核差旅）",
    },
    materials: [
      {
        id: "mat-b-card",
        type: "project_card",
        title: "望桐桥项目卡（CT-26110）",
        sourceAuthor: "沧汀销售系统",
        recordedAt: "2026-12-17",
        sortOrder: 1,
        content: `沧汀销售系统 / 渠道跟进 CT-26110
经办 林可

项目：北洄河望桐桥桥墩水下巡查
业主单位：北洄河桥梁管养处 袁工、许嘉禾
代理单位：沅砺工程服务有限公司 贺旭（工程部）
阶段：样表确认与排期核查
预估金额：6.8 万元（含两座桥合并估算口头价，差旅未核算）`,
      },
      {
        id: "mat-b-transcript",
        type: "transcript",
        title: "桥下踏勘录音节选（望桐桥）",
        sourceAuthor: "随身录音自动转写",
        recordedAt: "2026-12-18 09:46",
        sortOrder: 2,
        content: `2026-12-18 09:46 北洄河望桐桥踏勘节选
袁工：我们现在就卡望桐桥 7 号和 8 号墩，南渡桥还没跟处里谈，别列进去。去年给了一百多张黑不溜秋的照片，根本找不到是哪一面。
许嘉禾：我有现成小表，含桥编号、墩编号、哪一侧、文件名。大表有地址电话不外发。
袁工：先看一页样例，能按目录点回视频第几分几秒。先不提进场，巡查归巡查，检测签章另外签。
林可：周一五点前我发一版带「样例」字样的目录表给贺工转您，避免误以为已进场作业。`,
      },
    ],
    vault: {
      truthReconciliation: {
        summary:
          "现在只做望桐桥 7 号和 8 号墩水下巡查，南渡桥先不算；要先给一页标着「样例」的视频时间戳目录样表，别把巡查和法定检测签章混在一块，也别和砚湖水库搞混。",
        projectStage: "确认样表和排期",
        budgetStatus: "6.8 万是两座桥合在一起估的，还没算差旅，正式报价得拆开重算",
        timelineOverview: "周一 17:00 前发样表给贺旭转袁工 → 周二例会定下来再谈进场时间",
        conflicts: [
          {
            id: "cf-b-1",
            field: "项目范围（南渡桥）",
            oldValue: "渠道建议两座桥一趟合并巡查",
            newValue: "仅聚焦望桐桥 7 号/8 号墩，南渡桥暂不列入",
            severity: "high",
            explanation: "袁工明确南渡桥尚未与处里谈妥，当前不得打包写入交付范围。",
            evidence: [
              {
                materialId: "mat-b-transcript",
                materialTitle: "桥下踏勘录音节选（望桐桥）",
                quote: "我们现在就卡望桐桥 7 号和 8 号墩，南渡桥还没跟处里谈，别列进去。",
                speaker: "袁工",
              },
            ],
          },
          {
            id: "cf-b-2",
            field: "检测签章边界",
            oldValue: "代理希望报告同时出具桥梁检测结论",
            newValue: "仅交付巡查影像与索引，检测评级由检测单位另签",
            severity: "high",
            explanation: "混写会导致盖章卡审，上次因此延误小半个月。",
            evidence: [
              {
                materialId: "mat-b-transcript",
                materialTitle: "桥下踏勘录音节选（望桐桥）",
                quote: "先不提进场，巡查归巡查，检测签章另外签。",
                speaker: "袁工",
              },
            ],
          },
        ],
        crossProjectNoise: [],
      },
      stakeholderProtocol: {
        stakeholders: [
          {
            id: "st-b-yuan",
            name: "袁工",
            org: "北洄河桥梁管养处",
            roleType: "owner_decision",
            stance: "要求巡查结果可溯源到具体桥墩与视频时间点，拒绝口头推进进场和混写检测签章",
            coreConcerns: [
              "一页式视频时间戳目录样表",
              "按桥墩与迎水/背水面精准定位",
              "严守巡查与检测签章边界",
            ],
            evidence: [],
          },
          {
            id: "st-b-xu",
            name: "许嘉禾",
            org: "北洄河桥梁管养处",
            roleType: "owner_ops",
            stance: "提供脱敏小表字段规范，不外发含联系方式的大表",
            coreConcerns: ["固定文件名防链接过期", "保留原始高清图像"],
            evidence: [],
          },
          {
            id: "st-b-he",
            name: "贺旭",
            org: "沅砺工程服务有限公司",
            roleType: "channel_partner",
            stance: "代理对接望桐桥样表转交与打印排版催办，需严格与砚湖水库材料分流隔离",
            coreConcerns: [
              "周一 17:00 前拿到望桐桥 7/8 号墩索引样表转交袁工",
              "7 号墩巡查表修复最右列打印截断后单独发 PDF",
            ],
            evidence: [],
          },
        ],
        communicationRedlines: [
          {
            id: "rl-b-1",
            targetAudience: "owner",
            rule: "周一交付样表必须醒目标注「样例」字样，防止误认为已完成望桐桥实拍。",
            mustNotMention: ["南渡桥打包", "法定检测结论"],
            mustDo: ["标注「样例」水印", "仅展示 7/8 号墩字段结构"],
            reason: "避免例会误读并守住巡查与法定检测边界。",
            severity: "critical",
            evidence: [],
          },
        ],
      },
      techBoundary: {
        asrCorrections: [
          {
            wrongTerm: "王桐桥",
            correctTerm: "望桐桥",
            context: "桥名 ASR 同音误识别",
            evidence: [],
          },
        ],
        capabilityItems: [
          {
            id: "cap-b-1",
            customerPhrase: "按目录点回视频第几分几秒",
            plainTranslation: "水下影像与桥墩位置索引表",
            boundaryStatus: "engineering_schedule",
            ownerDept: "工程团队",
            explanation: "需结合 S2 录像与现场人工记录时间点，先交付样例模板。",
            evidence: [],
          },
          {
            id: "cap-b-2",
            customerPhrase: "出具桥梁病害检测结论",
            plainTranslation: "法定检测评级报告签章",
            boundaryStatus: "out_of_scope",
            ownerDept: "商务 / 合规",
            explanation: "超出沧汀巡查服务边界，必须由有资质检测单位另行签发。",
            evidence: [],
          },
        ],
        missingParameters: [
          {
            id: "mp-b-1",
            paramName: "7 号/8 号墩脱敏字段小表与上下游朝向确认",
            whyCritical: "决定索引表模板列设计与最终现场拍摄编号规则",
            askWhom: "许嘉禾",
            blockingStep: "周一样表定稿",
            evidence: [],
          },
        ],
      },
      actionRoadmap: {
        actions: [
          {
            id: "act-b-1",
            title: "制作一页带「样例」字样的视频时间戳索引样表并转交贺旭",
            owner: "林可",
            targetParty: "贺旭 / 袁工",
            deadline: "周一 17:00 前",
            urgency: "urgent",
            category: "channel_sync",
            details: "使用其他场景脱敏素材做演示，避免例会误判已完成望桐桥实拍。",
            completed: false,
            evidence: [],
          },
          {
            id: "act-b-2",
            title: "核对望桐桥单座巡查报价与差旅成本",
            owner: "林可",
            targetParty: "内部商务",
            deadline: "周二例会前",
            urgency: "high",
            category: "internal_align",
            details: "拆开原 6.8 万合并估算口径，补齐工程差旅核算。",
            completed: false,
            evidence: [],
          },
        ],
      },
      isolatedDrafts: {
        drafts: [
          {
            id: "draft-b-he",
            audienceType: "channel_partner",
            recipient: "贺旭（沅砺工程服务有限公司）",
            channel: "wechat",
            title: "望桐桥 7 号/8 号墩索引样表说明（周一发）",
            purpose: "同步样表结构，提醒转交袁工时保留「样例」标识与边界说明。",
            content: `贺工，望桐桥 7 号、8 号墩的一页式影像索引样表已整理好（已统一标注「样例」字样，采用历史脱敏素材演示结构）：

1. 字段涵盖桥编号、墩编号、上下游朝向、原始视频文件名及起止时间戳，方便周二例会直接按表回看；
2. 南渡桥暂未纳入本轮范围，且本次仅对应水下巡查影像归档，不包含检测评级签章。`,
            policyCheck: {
              passed: true,
              checkedRules: ["标注「样例」字样", "未混入南渡桥与砚湖水库"],
              violationsFound: [],
              autoRevised: false,
            },
          },
        ],
      },
    },
    welcomeMessage:
      "已切换到 **北洄河望桐桥桥墩水下巡查（CT-26110）**。里面存了望桐桥踏勘记录和 7/8 号墩样表待办，你可以直接发新材料、问进度或改样表话术。",
  },
  {
    project: {
      id: "scene-a-wanyu",
      code: "CT-26108",
      name: "湾屿理工大学双机科研与时间戳采集",
      sceneTag: "场景 A · 高校科研与二次开发",
      ownerOrg: "湾屿理工大学海洋感知课题组",
      channelOrg: null,
      salesRep: "林可",
      companyBackground: CANGTING_BACKGROUND,
      currentStage: "样片时间戳验证与借测登记",
      estimatedAmount: "单机拆分报价中（原预算 48 万）",
    },
    materials: [
      {
        id: "mat-a-transcript",
        type: "transcript",
        title: "湾屿理工课题组访谈转写节选",
        sourceAuthor: "随身录音自动转写",
        recordedAt: "2026-12-16 14:07",
        sortOrder: 1,
        content: `湾屿理工大学 2026/12/16 14:07 录音节选
小唐：我要画面里右下角那个时钟，但别烧在画上，我要原始帧时间戳用来跟惯导和水听器对齐，先给二三十秒无压缩原片和 Python 读取样例。
周老师：原先写本子说两套是计划，48 万预算里还要买相机和隔振台，别开 48 万过来，先拆一套的数给我，二号机写选配。
小唐：周五先看数据能不能读出来再借机，借测时间大概二十八号那周，我再问水池管理员。`,
      },
    ],
    vault: {
      truthReconciliation: {
        summary:
          "高校直签科研项目：眼下最要紧的不是借机下水池，而是先确认 S2 能不能给不带水印的原始帧时间戳和 Python 能读的样片；报价先按单机标配报，二号机列成选配。",
        projectStage: "先验样片时间戳，再排借测",
        budgetStatus: "48 万总预算还要买相机和隔振台，别整包报 48 万；先报一套，二号机写选配",
        timelineOverview: "周五午饭前发样片并确认时钟来源 → 28 号那周找工程排期借测",
        conflicts: [
          {
            id: "cf-a-1",
            field: "需求理解（水印 vs 原始时间戳）",
            oldValue: "误以为客户需要画面烧录时间水印",
            newValue: "客户需要未烧字原片 + 独立帧级采集时间戳表",
            severity: "high",
            explanation: "用于与惯导和水听器脚本对齐，微信压缩视频或烧字水印均不可用。",
            evidence: [
              {
                materialId: "mat-a-transcript",
                materialTitle: "湾屿理工课题组访谈转写节选",
                quote:
                  "我要画面里右下角那个时钟，但别烧在画上，我要原始帧时间戳用来跟惯导和水听器对齐",
                speaker: "小唐",
              },
            ],
          },
          {
            id: "cf-a-2",
            field: "报价套数与金额",
            oldValue: "按两套整包 48 万口径准备",
            newValue: "先拆单机一套报价，二号机列为选配",
            severity: "high",
            explanation: "48 万还需覆盖相机与隔振台，避免财务追问单一来源采购。",
            evidence: [
              {
                materialId: "mat-a-transcript",
                materialTitle: "湾屿理工课题组访谈转写节选",
                quote: "别开 48 万过来，先拆一套的数给我，二号机写个选配",
                speaker: "周老师",
              },
            ],
          },
        ],
        crossProjectNoise: [],
      },
      stakeholderProtocol: {
        stakeholders: [
          {
            id: "st-a-zhou",
            name: "周老师",
            org: "湾屿理工大学海洋感知课题组",
            roleType: "owner_decision",
            stance: "关注开题演示效果、财务合规拆分报价及开票属性（设备/服务）",
            coreConcerns: ["单机拆分报价规避财务卡审", "下月开题借测样机"],
            evidence: [],
          },
          {
            id: "st-a-tang",
            name: "小唐",
            org: "湾屿理工大学海洋感知课题组",
            roleType: "owner_ops",
            stance: "技术把关人，数据读不通绝不浪费时间借机",
            coreConcerns: [
              "无压缩 20–30 秒样片",
              "采集端帧级时间戳与延时抖动说明",
              "Python 读取样例",
            ],
            evidence: [],
          },
        ],
        communicationRedlines: [
          {
            id: "rl-a-1",
            targetAudience: "owner",
            rule: "未获固件团队确认前，不得口头承诺支持硬件采集端精确时间戳或原生 ROS 2。",
            mustNotMention: ["整包 48 万报价"],
            mustDo: ["拆分为单套标配 + 二号机选配", "发送无压缩网盘样片"],
            reason: "科研对接容错率低，需先验证再借测。",
            severity: "high",
            evidence: [],
          },
        ],
      },
      techBoundary: {
        asrCorrections: [
          {
            wrongTerm: "罗斯兔",
            correctTerm: "ROS 2",
            context: "机器人操作系统英文发音转写",
            evidence: [],
          },
        ],
        capabilityItems: [
          {
            id: "cap-a-1",
            customerPhrase: "设备采集端原始帧时间戳导出",
            plainTranslation: "无水印原片 + 对齐用时间戳清单",
            boundaryStatus: "rd_evaluation",
            ownerDept: "研发 / 固件团队",
            explanation: "需固件确认时间戳打点位置（采集端 vs 上位机）及延时抖动范围。",
            evidence: [],
          },
          {
            id: "cap-a-2",
            customerPhrase: "28 号那周借机水池实测",
            plainTranslation: "高校样机借测与人员排期",
            boundaryStatus: "engineering_schedule",
            ownerDept: "工程团队",
            explanation: "需先登记需求并待数据样例验证通过后，由工程团队统一排期。",
            evidence: [],
          },
        ],
        missingParameters: [
          {
            id: "mp-a-1",
            paramName: "固件时间戳来源（设备端 vs 上位机）与延时抖动说明",
            whyCritical: "决定小唐能否用于惯导和水听器对齐，前置阻塞样机借测",
            askWhom: "研发 / 固件团队",
            blockingStep: "周五午饭前回复样片验证",
            evidence: [],
          },
        ],
      },
      actionRoadmap: {
        actions: [
          {
            id: "act-a-1",
            title: "向固件确认原始帧时间戳方案并准备 20–30 秒无压缩样片",
            owner: "林可",
            targetParty: "小唐",
            deadline: "周五 12:00 前",
            urgency: "urgent",
            category: "internal_align",
            details: "切勿通过微信直接压画质发送，需采用无压缩下载链接。",
            completed: false,
            evidence: [],
          },
          {
            id: "act-a-2",
            title: "出具单机一套报价（二号机列选配）及开票口径确认",
            owner: "林可",
            targetParty: "周老师",
            deadline: "下周初",
            urgency: "high",
            category: "owner_delivery",
            details: "发至项目群，附件勿加密。",
            completed: false,
            evidence: [],
          },
        ],
      },
      isolatedDrafts: {
        drafts: [
          {
            id: "draft-a-tang",
            audienceType: "owner",
            recipient: "周老师 / 小唐（湾屿理工）",
            channel: "wechat",
            title: "样片时间戳与单机拆分说明（周五午前）",
            purpose: "对齐原始时间戳确认进展与无压缩样片发送方式。",
            content: `周老师、小唐，按今天沟通整理两个同步点：

1. 数据样例与时间戳：我已请固件同事核实当前样片时间戳打点来源（设备采集端 vs 上位机接收端）及延时情况，准备 20–30 秒未烧字水印原片后以非压缩方式发您先用 Python 读取验证；
2. 报价与借测：按老师要求先拆单机一套标配报价，二号机列为选配，不按原 48 万整包出具。水池借测等数据读通后我再同步工程团队排期。`,
            policyCheck: {
              passed: true,
              checkedRules: ["拆分为单机报价", "未超前承诺固件采集端硬件时钟"],
              violationsFound: [],
              autoRevised: false,
            },
          },
        ],
      },
    },
    welcomeMessage:
      "已切换到 **湾屿理工大学双机科研与时间戳采集（CT-26108）**。里面存了课题组访谈重点和时间戳验证待办，随时可以提问或发新材料进来。",
  },
];
