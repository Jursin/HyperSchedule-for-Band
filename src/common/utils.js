const prompt = require("@system.prompt")
const storage = require("@system.storage")

const STORAGE_KEY = "schedule_data"

// 时段分隔默认值
const DEFAULT_MORNING_SPLIT = "12:00"
const DEFAULT_EVENING_SPLIT = "18:00"

// 课前倒计时提前量默认值，课表未下发时使用
const DEFAULT_PRE_CLASS_MINUTES = 10

function formatTime(date) {
  return pad2(date.getHours()) + ":" + pad2(date.getMinutes())
}

// 提前量按整数分钟取，非法值回落默认值，0 表示不显示倒计时
function normalizePreClassMinutes(value) {
  const minutes = parseInt(value, 10)
  if (Number.isNaN(minutes) || minutes < 0 || minutes > 24 * 60) {
    return DEFAULT_PRE_CLASS_MINUTES
  }
  return minutes
}

function createEmptySchedule() {
  return {
    courses: [],
    timeSlots: [],
    config: {
      semesterStartDate: "",
      semesterTotalWeeks: "",
      morningAfternoonSplit: DEFAULT_MORNING_SPLIT,
      afternoonEveningSplit: DEFAULT_EVENING_SPLIT,
      preClassMinutes: DEFAULT_PRE_CLASS_MINUTES
    }
  }
}

function normalizeConfig(raw) {
  const config = raw && typeof raw === "object" ? raw : {}
  return {
    semesterStartDate: config.semesterStartDate || "",
    semesterTotalWeeks: config.semesterTotalWeeks || "",
    morningAfternoonSplit: config.morningAfternoonSplit || DEFAULT_MORNING_SPLIT,
    afternoonEveningSplit: config.afternoonEveningSplit || DEFAULT_EVENING_SPLIT,
    preClassMinutes: normalizePreClassMinutes(config.preClassMinutes)
  }
}

function periodSplits(config) {
  const normalized = normalizeConfig(config)
  const morning = timeToMinutes(normalized.morningAfternoonSplit)
  const evening = timeToMinutes(normalized.afternoonEveningSplit)
  return {
    morning: morning === null ? timeToMinutes(DEFAULT_MORNING_SPLIT) : morning,
    evening: evening === null ? timeToMinutes(DEFAULT_EVENING_SPLIT) : evening
  }
}

function normalizeScheduleData(data) {
  if (!data || typeof data !== "object") {
    return createEmptySchedule()
  }
  return {
    courses: Array.isArray(data.courses)
      ? data.courses.filter((item) => item && typeof item === "object")
      : [],
    timeSlots: Array.isArray(data.timeSlots)
      ? data.timeSlots.filter((item) => item && typeof item === "object")
      : [],
    config: normalizeConfig(data.config)
  }
}

function weekFromStart(startDate, targetDate) {
  if (!startDate) {
    return 0
  }
  const start = new Date(startDate + "T00:00:00")
  if (Number.isNaN(start.getTime())) {
    return 0
  }
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  const target = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate())
  target.setDate(target.getDate() - ((target.getDay() + 6) % 7))
  const diffDays = Math.round(
    (Date.UTC(target.getFullYear(), target.getMonth(), target.getDate()) -
      Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) /
      86400000
  )
  return diffDays < 0 ? -1 : Math.floor(diffDays / 7) + 1
}

function sectionTextOf(item) {
  if (item.isCustomTime === true) {
    return ""
  }
  const start = Number(item.startSection)
  const end = Number(item.endSection)
  if (!(start > 0)) {
    return ""
  }
  return end > start ? "第" + start + "-" + end + "节" : "第" + start + "节"
}

function resolveCourseRangeMinutes(item, slotMap) {
  let startText = item.customStartTime
  let endText = item.customEndTime
  if (item.isCustomTime !== true || !startText || !endText) {
    const startSlot = slotMap[item.startSection]
    const endSlot = slotMap[item.endSection]
    startText = startSlot && startSlot.startTime
    endText = endSlot && endSlot.endTime
  }
  const start = timeToMinutes(startText)
  const end = timeToMinutes(endText)
  return start !== null && end !== null ? {start, end} : null
}

function minutesToText(minutes) {
  return pad2(Math.floor(minutes / 60)) + ":" + pad2(minutes % 60)
}

function courseSource(item) {
  return {
    name: item.name,
    day: item.day,
    isCustomTime: item.isCustomTime === true,
    startSection: item.startSection,
    endSection: item.endSection,
    customStartTime: item.customStartTime || "",
    customEndTime: item.customEndTime || ""
  }
}

function sameCourseSource(left, right) {
  if (!left || !right || left.name !== right.name || left.day !== right.day) {
    return false
  }
  if (left.isCustomTime || right.isCustomTime) {
    return (
      left.isCustomTime === right.isCustomTime &&
      left.customStartTime === right.customStartTime &&
      left.customEndTime === right.customEndTime
    )
  }
  return left.startSection === right.startSection && left.endSection === right.endSection
}

// 读取本地课表，数据损坏或不存在时返回空表
function readSchedule(callback) {
  storage.get({
    key: STORAGE_KEY,
    success: (raw) => {
      let data = null
      try {
        data = JSON.parse(raw)
      } catch (err) {
        data = null
      }
      callback(normalizeScheduleData(data))
    },
    fail: () => callback(createEmptySchedule())
  })
}

// 归一化后写入本地课表，回调第二个参数是实际落盘的课表
function saveSchedule(data, callback) {
  const schedule = normalizeScheduleData(data)
  storage.set({
    key: STORAGE_KEY,
    value: JSON.stringify(schedule),
    success: () => {
      if (callback) {
        callback(true, schedule)
      }
    },
    fail: () => {
      if (callback) {
        callback(false, schedule)
      }
    }
  })
}

function clearSchedule(callback) {
  saveSchedule(createEmptySchedule(), callback)
}

// 缺字段直接拒绝
function tryExtractSchedule(raw) {
  const payload = typeof raw === "string" ? JSON.parse(raw) : raw
  if (!payload || !Array.isArray(payload.courses) || !Array.isArray(payload.timeSlots)) {
    return null
  }
  return payload
}

function showToast(message) {
  prompt.showToast({
    message,
    duration: 2000
  })
}

function timeToMinutes(text) {
  if (!text || typeof text !== "string") {
    return null
  }
  const match = text.match(/^(\d{1,2}):(\d{2})$/)
  if (!match) {
    return null
  }
  const hour = parseInt(match[1], 10)
  const minute = parseInt(match[2], 10)
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null
  }
  return hour * 60 + minute
}

function minutesOfDay() {
  const now = new Date()
  return now.getHours() * 60 + now.getMinutes()
}

// 启动时立即刷新，后续在每分钟边界更新
function startClock(vm, onTick) {
  stopClock(vm)
  const tick = () => {
    const now = new Date()
    vm.currentTime = formatTime(now)
    const delay = (60 - now.getSeconds()) * 1000 - now.getMilliseconds()
    vm.timerId = setTimeout(tick, delay)
    if (typeof onTick === "function") {
      onTick()
    }
  }
  tick()
}

function stopClock(vm) {
  if (vm.timerId) {
    clearTimeout(vm.timerId)
    vm.timerId = 0
  }
}

function pad2(value) {
  return (value + "").padStart(2, "0")
}

module.exports = {
  minutesOfDay,
  createEmptySchedule,
  normalizePreClassMinutes,
  periodSplits,
  normalizeScheduleData,
  weekFromStart,
  sectionTextOf,
  resolveCourseRangeMinutes,
  minutesToText,
  courseSource,
  sameCourseSource,
  readSchedule,
  saveSchedule,
  clearSchedule,
  tryExtractSchedule,
  showToast,
  timeToMinutes,
  startClock,
  stopClock,
  pad2
}
