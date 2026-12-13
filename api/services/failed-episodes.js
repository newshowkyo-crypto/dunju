'use strict';

const ShortVideo = require('../models/ShortVideo');
const TranscodeJob = require('../models/TranscodeJob');

// 只纳入当前源文件的失败任务。已删除的剧集、已更换的片源及独立上传不属于待处理队列。
function failedEpisodes(filter, tail) {
  return TranscodeJob.aggregate([
    { $match: { status: 'failed', videoId: /^sv:[a-f\d]{24}$/, inputKey: { $ne: '' } } },
    { $project: { episodeId: { $toObjectId: { $substrBytes: ['$videoId', 3, 24] } }, inputKey: 1 } },
    { $lookup: { from: ShortVideo.collection.name, localField: 'episodeId', foreignField: '_id', as: 'episode' } },
    { $unwind: '$episode' },
    { $match: { $expr: { $eq: ['$episode.videoUrl', '$inputKey'] } } },
    { $replaceWith: '$episode' },
    { $match: filter },
    ...tail,
  ]);
}

module.exports = { failedEpisodes };
