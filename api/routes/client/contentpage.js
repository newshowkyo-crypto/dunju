const express = require('express');
const ContentPage = require('../../models/ContentPage');
const Setting = require('../../models/Setting');
const { clientAuth } = require('../../middlewares/auth');
// L36：CMS 标题/正文按请求 locale 回退解析
const { pickLocalized, resolveRequestLocale } = require('../../lib/localized');
// L41：读取端净化（写入端 seed/init-db 用同一模块）
const {
  sanitizeContentPageFields,
  resolveContactPlaceholders,
} = require('../../services/cms-sanitizer');

const router = express.Router();

async function loadContactEmail() {
  try {
    const setting = await Setting.findOne().lean();
    return String(setting?.contactEmail || '').trim();
  } catch {
    return '';
  }
}

// 对齐原版 contentpage/retrieveContentPages
// 返回：{ status, data: [{ name, title, icon, description, sortOrder, policyVersion, effectiveAt, localized }] }
// 线上原版实测（2026-11-14）：共 5 页、sort 均为 0，接口按 createdAt 倒序返回
// （Disclaimer → Playback → Benefits → Contact → Team），移动端页脚按该顺序渲染。
router.get('/retrieveContentPages', clientAuth, async (req, res) => {
  try {
    const locale = resolveRequestLocale(req);
    const contactEmail = await loadContactEmail();
    const rows = await ContentPage.find({ isActive: true })
      .sort({ sortOrder: 1, createdAt: -1 })
      .lean();
    // L41：输出前统一净化 + 注入正式联系方式占位符；localized.description 取净化后的本地化值
    const data = rows.map((p) => {
      const safe = sanitizeContentPageFields(p);
      safe.description = resolveContactPlaceholders(safe.description, contactEmail);
      if (safe.descriptionLocalized && typeof safe.descriptionLocalized === 'object') {
        const localized = {};
        for (const [lang, value] of Object.entries(safe.descriptionLocalized)) {
          localized[lang] = resolveContactPlaceholders(value, contactEmail);
        }
        safe.descriptionLocalized = localized;
      }
      return {
        ...safe,
        localized: {
          title: pickLocalized(p, 'title', locale).value,
          description: pickLocalized(
            { description: safe.description, descriptionLocalized: safe.descriptionLocalized },
            'description',
            locale
          ).value,
        },
      };
    });
    res.json({ status: true, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
