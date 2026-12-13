// A small LeRobot dataset on a pretend Hugging Face, for the tests of the pane's reading of one
// (the same shape as the fakes of tests/pscom/lerobot-read.test.js).
export const NAMES = ['shoulder_pan', 'shoulder_lift', 'elbow_flex', 'wrist_flex', 'wrist_roll', 'gripper'];
export const INFO = {
  codebase_version: 'v3.0', robot_type: 'so100_follower', total_episodes: 2, fps: 30,
  data_path: 'data/chunk-{chunk_index:03d}/file-{file_index:03d}.parquet',
  features: { 'observation.state': { dtype: 'float32', shape: [6], names: NAMES.map((n) => `${n}.pos`) } },
};
/** The SO-101's joint limits, as its bundle gives them. */
export const SO101_BUNDLE = {
  rootLink: 'base',
  joints: [
    { name: 'gripper_frame_joint', type: 'fixed', lower: 0, upper: 0 },
    { name: 'gripper', type: 'revolute', lower: -0.174533, upper: 1.74533 },
    { name: 'wrist_roll', type: 'revolute', lower: -2.74385, upper: 2.84121 },
    { name: 'wrist_flex', type: 'revolute', lower: -1.65806, upper: 1.65806 },
    { name: 'elbow_flex', type: 'revolute', lower: -1.69, upper: 1.69 },
    { name: 'shoulder_lift', type: 'revolute', lower: -1.74533, upper: 1.74533 },
    { name: 'shoulder_pan', type: 'revolute', lower: -1.91986, upper: 1.91986 },
  ],
};

const row = (i: number, episode: number, t: number, state: number[]) => ({ index: BigInt(i), episode_index: BigInt(episode), timestamp: t, 'observation.state': state });
/** Two episodes in one file: episode 0 of three rows, episode 1 of two. */
const DATA = [
  row(0, 0, 0, [0, 0, 0, 0, 0, 0]), row(1, 0, 0.5, [50, 0, 0, 0, 0, 50]), row(2, 0, 1, [100, 0, 0, 0, 0, 100]),
  row(3, 1, 0, [0, 0, 0, 0, 0, 50]), row(4, 1, 0.5, [100, -100, 0, 0, 0, 100]),
];
const EPISODES = [
  { episode_index: 0n, 'data/chunk_index': 0n, 'data/file_index': 0n, dataset_from_index: 0n, dataset_to_index: 3n, length: 3n },
  { episode_index: 1n, 'data/chunk_index': 0n, 'data/file_index': 0n, dataset_from_index: 3n, dataset_to_index: 5n, length: 2n },
];

/** `fetchImpl` and a Parquet reader answering for `repo`, with every address asked for. */
export function fakeHub({ repo = 'lerobot/demo', info = INFO as unknown, status = 0, offline = false } = {}) {
  const base = `https://huggingface.co/datasets/${repo}/resolve/main/`;
  const asked: string[] = [];
  const tables: Record<string, Record<string, unknown>[]> = {
    'meta/episodes/chunk-000/file-000.parquet': EPISODES,
    'data/chunk-000/file-000.parquet': DATA,
  };
  const fetchImpl = async (url: string) => {
    asked.push(url);
    if (offline) throw new TypeError('Failed to fetch');
    if (!url.startsWith(base) || url.slice(base.length) !== 'meta/info.json') return { ok: false, status: 404, json: async () => ({}) };
    if (status) return { ok: false, status, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => info };
  };
  const parquet = {
    asyncBufferFromUrl: async ({ url }: { url: string }) => {
      asked.push(url);
      const path = url.slice(base.length);
      if (!url.startsWith(base) || !tables[path]) throw new Error(`Error fetching ${url}: 404`);
      return { path };
    },
    parquetMetadataAsync: async (file: { path: string }) => ({ num_rows: BigInt(tables[file.path].length) }),
    parquetReadObjects: async ({ file, columns, rowStart = 0, rowEnd }: { file: { path: string }; columns: string[]; rowStart?: number; rowEnd?: number }) =>
      tables[file.path].slice(rowStart, rowEnd).map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))),
  };
  return { fetchImpl, parquet, asked, base };
}
