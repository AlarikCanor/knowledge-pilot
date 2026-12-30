/**
 * weather-tool.test.ts —— get_weather 工具测试
 *
 * 前两部分为纯单元测试（不依赖网络）；
 * 第三部分为集成测试，依赖 open-meteo API 可达（不可达时自动跳过，不算失败）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeWeatherCode, executeTool, TOOL_SCHEMAS } from '../src/agent/tools.js';

test('WMO 天气代码映射：已知代码返回中文描述', () => {
  assert.equal(describeWeatherCode(0), '晴');
  assert.equal(describeWeatherCode(3), '阴');
  assert.equal(describeWeatherCode(61), '小雨');
  assert.equal(describeWeatherCode(95), '雷暴');
});

test('WMO 天气代码映射：未知代码返回兜底文案', () => {
  assert.equal(describeWeatherCode(999), '天气码 999');
});

test('工具清单中已注册 get_weather，且参数定义正确', () => {
  const weather = TOOL_SCHEMAS.find((t) => t.function.name === 'get_weather');
  assert.ok(weather, 'TOOL_SCHEMAS 应包含 get_weather');
  const props = weather.function.parameters.properties as Record<string, { type: string; description?: string }>;
  assert.equal(props.city?.type, 'string', '应有 city 参数');
  assert.ok(Array.isArray(weather.function.parameters.required), '应有 required 数组');
  assert.ok((weather.function.parameters.required as string[]).includes('city'));
});

test('get_weather 缺少 city 参数时返回错误 JSON 而不抛异常', async () => {
  const result = await executeTool('get_weather', {}, {
    vectorStore: {} as never,
    embedding: {} as never,
    defaultTopK: 5,
    citations: [],
  });
  const parsed = JSON.parse(result) as { error?: string };
  assert.ok(parsed.error, '应返回 error 字段');
  assert.ok(parsed.error!.includes('city'), '错误信息应提示 city 参数');
});

test('get_weather 联网集成测试：查询上海实时天气（网络不可达时跳过）', async () => {
  let online = true;
  try {
    await fetch('https://geocoding-api.open-meteo.com/v1/search?name=test&count=1', {
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    online = false;
  }
  if (!online) {
    console.log('  [跳过] open-meteo 不可达，跳过联网集成测试');
    return;
  }

  const result = await executeTool('get_weather', { city: '上海', days: 2 }, {
    vectorStore: {} as never,
    embedding: {} as never,
    defaultTopK: 5,
    citations: [],
  });
  const parsed = JSON.parse(result) as {
    location?: string;
    current?: { weather: string; tempC: number; humidityPct: number; windKmh: number };
    daily?: { date: string; weather: string; maxC: number; minC: number }[];
    error?: string;
  };

  assert.ok(!parsed.error, `不应报错：${parsed.error ?? ''}`);
  assert.ok(parsed.location?.includes('上海'), `location 应包含上海：${parsed.location}`);
  assert.ok(parsed.current, '应返回 current 实时数据');
  assert.equal(typeof parsed.current!.tempC, 'number', 'tempC 应为数字');
  assert.ok(parsed.current!.weather.length > 0, 'weather 应有中文描述');
  assert.ok(parsed.daily && parsed.daily.length >= 1, '应至少返回 1 天预报');
  assert.equal(parsed.daily!.length, 2, 'days=2 应返回 2 天预报');
});
