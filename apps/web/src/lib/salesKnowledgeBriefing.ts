export interface S2BaselineItem {
  id: string;
  title: string;
  tag: string;
  badgeClass: "badge-ok" | "badge-neutral" | "badge-owner" | "badge-warn";
  description: string;
}

export const S2_PRODUCT_BASELINE: {
  productName: string;
  items: S2BaselineItem[];
} = {
  productName: "汐眼 S2 带缆水下观察机器人",
  items: [
    {
      id: "s2-standard",
      title: "标准包直接能做",
      tag: "S2 标配",
      badgeClass: "badge-ok",
      description: "主机、控制端、照明、可见光相机；常规水下录像、拍照、回看和定点复拍都够用。",
    },
    {
      id: "s2-optional",
      title: "按现场需要加配",
      tag: "项目选配",
      badgeClass: "badge-neutral",
      description:
        "图像声呐（水浑看不清时用）、特定相机、水下定位附件（多点位复拍对齐）；看水深和水质决定配不配。",
    },
    {
      id: "s2-eng",
      title: "找工程团队排期",
      tag: "工程排期",
      badgeClass: "badge-owner",
      description:
        "借测、现场演示和巡查作业，销售只能先登记，样机和出差人员由工程团队统一排期，不能私自定进场日期。",
    },
    {
      id: "s2-rd",
      title: "找研发团队评估",
      tag: "研发评估",
      badgeClass: "badge-warn",
      description:
        "定制抓东西/清杂物的工具（如机械爪清缠绕物）和科研数据接口（如原始帧时间戳、SDK/ROS 2），必须先找研发和固件评估，不能口头承诺“保证清干净”或“原生直出”。",
    },
  ],
};

export interface SalesKnowledgeCard {
  id: string;
  category: "工况与工程原理" | "产品与技术边界" | "行业商务与合规" | "现场摸底清单";
  title: string;
  summary: string;
  keyPoints: string[];
}

const UNIVERSAL_DISCOVERY_CARD: SalesKnowledgeCard = {
  id: "universal-discovery-4",
  category: "现场摸底清单",
  title: "去现场必问的 4 件事",
  summary: "每次拜访或收料先把这 4 件事问清，免得把干不了的活当成标配答应下来。",
  keyPoints: [
    "水深和水流：决定线缆带多长、配重怎么选、机器人下去稳不稳。",
    "水浑不浑：水太浑可见光看不清，得考虑加图像声呐。",
    "只看不干，还是又要抓又要接口：只拍照录像走 S2 标配和工程排期；涉及抓东西、清理或数据接口，一律先找研发评估。",
    "资料能不能外发、合同怎么签：老图纸老照片往往只能现场看；有代理在中间时，给业主的话和给代理的话必须分开。",
  ],
};

const SCENE_KNOWLEDGE_MAP: Record<string, { sceneLabel: string; cards: SalesKnowledgeCard[] }> = {
  "CT-26114": {
    sceneLabel: "水库大坝与进水口水工场景",
    cards: [
      {
        id: "yanhu-structures",
        category: "工况与工程原理",
        title: "水工结构常识：迎水面接缝与进水口拦污栅",
        summary: "听懂业主口语和转写错词背后的真实部位，才能判断该做定点拍摄还是风险评估。",
        keyPoints: [
          "迎水面是大坝直接接触库水的一侧坡面，运行班通常最关心几条接缝的定点复拍前后对比，无需过度推销复杂三维建模或全景拼接。",
          "拦污栅是水库进水口外侧拦截杂物的水下金属格栅，防止异物卷入闸门或机组；语音转写常把“拦污栅”误听成“栏屋山”。",
          "“捞水草”与水下拦污栅缠绕物风险完全不同：后者可能是积攒的大团旧渔网、编织袋或旧绳，体积与缠绕力度远超水面漂浮物。",
        ],
      },
      {
        id: "yanhu-rov-safety",
        category: "产品与技术边界",
        title: "ROV 安全边界：为何演示小爪不能承诺“水下清网/绳”",
        summary: "展会夹矿泉水瓶或搬砖的演示爪，与水下拦污栅大团缠绕物不是一个安全量级。",
        keyPoints: [
          "推进器缠绕风险：松散渔网、旧绳和塑料袋极易被带缆观察机器人螺旋桨吸入，导致卡死失控甚至设备回收困难。",
          "反作用力限制：ROV 在水中没有刚性支点，用小型电动夹爪强行拧扯重型缠绕物时，容易把机身自身反扭失稳。",
          "标准处理动作：先用 S2 标配相机/声呐探查拍清杂物形态，同时收集水深、流速与脱敏近照，提交研发工具组评估可行性。",
        ],
      },
      {
        id: "yanhu-compliance",
        category: "行业商务与合规",
        title: "水利合规与渠道隔离：涉密资料室与维修框架口径",
        summary: "水库档案合规敏感且代理口头估价往往未经业主认可，对外必须严格分轨沟通。",
        keyPoints: [
          "大坝设计图与带标注历史接缝照片通常属于内部涉密或受控档案，只能提出“到资料室现场查阅”，严禁要求业主外发整套资料。",
          "渠道代理商的“日常维修框架”经常不涵盖专项水下查坝，切勿默认业主认可代理的口头打包价（如 16 万）或直接向业主复述。",
          "推进策略：将“迎水面接缝检查”与“进水口杂物清理”拆项沟通，检查项可给初步思路，清理项在研发结论出来前必须留白。",
        ],
      },
    ],
  },
  "CT-26110": {
    sceneLabel: "市政/交通桥梁水下巡查场景",
    cards: [
      {
        id: "wangtong-index",
        category: "工况与工程原理",
        title: "桥梁管养痛点：墩号、迎/背水面与视频时间戳索引",
        summary: "业主怕的不是“没拍到”，而是拿到几百张黑糊照片却分不清哪一面、找不到回放位置。",
        keyPoints: [
          "核心交付物是一页清楚的索引表：桥编号、墩编号、上下游/迎背水面、原始视频文件名、起止分秒。",
          "文件名固定并在本地归档，免得网盘链接过期找不着。",
          "保留高清原视频，方便管养工程师开会或后面对比排查。",
        ],
      },
      {
        id: "wangtong-qualification",
        category: "行业商务与合规",
        title: "资质法规红线：日常水下巡查影像 vs 法定检测签章",
        summary: "把“巡查影像服务”写成“检测结论”会直接导致业主盖章卡审、结算延误。",
        keyPoints: [
          "沧汀承担水下可见光/声呐巡查拍摄与点位索引归档，帮助管养方掌握水下表观状态。",
          "桥梁结构病害评级、承载力结论与法定检测签章，必须由具备相应资质的第三方检测单位另行签发。",
          "沟通与样表备注中应主动写明“本成果仅用于巡查影像归档，不含法定检测评级签章”。",
        ],
      },
      {
        id: "wangtong-channel",
        category: "行业商务与合规",
        title: "渠道协同规范：样表水印与多桥合并估价拆解",
        summary: "跨桥打包和未标注“样例”的演示文件，极易在业主例会引发误判。",
        keyPoints: [
          "进场前用于对齐字段结构的样表，必须使用脱敏素材并醒目标注「样例」字样，防止误认为已完成实拍作业。",
          "未跟处里谈妥的桥（如南渡桥）不得写入当前交付清单；渠道口头的两桥合并估价须拆回单座桥并补齐工程差旅成本。",
          "含内部联系人地址电话的台账大表只用于现场对齐，请业主提供脱敏字段小表即可。",
        ],
      },
    ],
  },
  "CT-26108": {
    sceneLabel: "高校海洋感知科研与二次开发场景",
    cards: [
      {
        id: "wanyu-timestamp",
        category: "工况与工程原理",
        title: "传感器同步原理：OSD 画面烧字水印 vs 帧级原始时间戳",
        summary:
          "巡检视频爱在右下角烧录时间水印，但科研做多传感器对齐需要完全干净的原片与独立时间表。",
        keyPoints: [
          "OSD 烧字水印把时钟像素画死在视频图像里，算法无法直接解析，且可能遮挡特征点干扰视觉SLAM/检测。",
          "课题组将相机帧与惯导（IMU）、水听器对齐时，依赖未烧字原片 + 独立逐帧时间戳清单，并需明确打点在相机采集端还是上位机接收端。",
          "若时间戳来自上位机接收端，还需向固件确认网络传输延时与抖动范围，避免实验对齐误差超预期。",
        ],
      },
      {
        id: "wanyu-research-boundary",
        category: "产品与技术边界",
        title: "科研开放边界：接口清单、固件确认与无压缩样片传输",
        summary: "高校技术把关人重实测数据，数据读不通前不要盲目推借测排期。",
        keyPoints: [
          "S2 科研资料与开发接口严格以对应配置的官方接口清单为准；未获固件团队确认前，严禁承诺原生 ROS 2 或硬件同步直出。",
          "验证样片（如 20–30 秒原片）切勿直接通过微信聊天视频发送——二次转码压缩会破坏编码格式和帧时序信息。",
          "正确顺序：先由研发/固件确认时间戳来源 → 发无压缩下载链接与 Python 读取样例 → 验证通过后再由工程团队排期水池借测。",
        ],
      },
      {
        id: "wanyu-procurement",
        category: "行业商务与合规",
        title: "高校采购财务常识：课题总预算拆分与单一来源规避",
        summary: "课题总预算往往覆盖整间实验室多套设备，照着总额整包报价反而容易卡在财务审批。",
        keyPoints: [
          "老师口中的项目预算（如 48 万）常需同时采购相机、标定架、隔振台等配套，不是单一水下机器人的可花上限。",
          "高额单包采购易触发高校“单一来源”或公开招标严格审核，报价时应先拆单套标配、二号机及选配件另行单列。",
          "提前确认开票类目需求（设备购置 vs 技术服务），并确保群内报价附件未加密便于财务/老师直接传阅。",
        ],
      },
    ],
  },
};

export function getProjectSalesKnowledge(
  project: { id: string; code: string; sceneTag?: string } | null,
): { sceneLabel: string; cards: SalesKnowledgeCard[] } {
  const byIdOrCode =
    (project?.code && SCENE_KNOWLEDGE_MAP[project.code]) ||
    (project?.id === "scene-c-yanhu"
      ? SCENE_KNOWLEDGE_MAP["CT-26114"]
      : project?.id === "cross-ct-26110"
        ? SCENE_KNOWLEDGE_MAP["CT-26110"]
        : project?.id === "scene-a-wanyu"
          ? SCENE_KNOWLEDGE_MAP["CT-26108"]
          : null);

  if (byIdOrCode) {
    return {
      sceneLabel: byIdOrCode.sceneLabel,
      cards: [...byIdOrCode.cards, UNIVERSAL_DISCOVERY_CARD],
    };
  }

  return {
    sceneLabel: project?.sceneTag?.trim() || "通用水下机器人销售场景",
    cards: [
      UNIVERSAL_DISCOVERY_CARD,
      {
        id: "generic-role-isolation",
        category: "行业商务与合规",
        title: "有代理在中间，话要分开说",
        summary: "只要项目经过代理，给业主看的内容和给代理看的内容必须拆开。",
        keyPoints: [
          "跟业主聊现场问题、技术边界和准备清单，别照搬代理没跟业主对过的口头价。",
          "跟代理同步分项大概数和暂时估不准的留白项，标清哪些要等工程排期或研发评估。",
          "导入第一份拜访材料后，助手会自动按对象写好草稿，并列出不能碰的红线。",
        ],
      },
    ],
  };
}
