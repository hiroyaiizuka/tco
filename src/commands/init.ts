import { createInterface } from 'node:readline';
import { ConfigService } from '../services/ConfigService.js';
import { formatOutput } from '../utils/output.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

export async function initCommand(
  vaultPathArg?: string,
  options: { json: boolean } = { json: false },
  configService: ConfigService = new ConfigService(),
): Promise<void> {
  try {
    let vaultPath = vaultPathArg;

    if (!vaultPath) {
      if (options.json) {
        throw new TcoError('invalid_argument', 'vaultPath is required in --json mode. Pass it as: tco init <vaultPath> --json');
      }
      // Interactive prompt
      vaultPath = await promptVaultPath();
    }

    vaultPath = configService.validateObsidianVaultPath(vaultPath);
    const notice = await configService.saveConfig({ vaultPath });
    if (notice) console.error(notice);

    if (options.json) {
      console.log(formatOutput({ success: true, vaultPath }, true));
    } else {
      console.log(`Initialized tco with vault: ${vaultPath}`);
      console.log('Config saved to ~/.tcorc');
      console.log('Next: run `tco doctor` to check the vault and the TaskChute plugin.');
      console.log('TaskChute for Obsidian: https://obsidian.levers.co.jp/ja/taskchute-for-obsidian');
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

function promptVaultPath(): Promise<string> {
  return new Promise((resolve, reject) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    let settled = false;

    const rejectOnce = (message: string): void => {
      if (settled) return;
      settled = true;
      reject(new TcoError('invalid_argument', message));
    };

    rl.on('close', () => {
      if (!settled) {
        rejectOnce('Vault path is required.');
      }
    });

    rl.question('Enter the path to your Obsidian vault: ', answer => {
      if (settled) return;
      const trimmed = answer.trim();
      if (!trimmed) {
        settled = true;
        rl.close();
        reject(new TcoError('invalid_argument', 'Vault path is required.'));
        return;
      }
      settled = true;
      resolve(trimmed);
      rl.close();
    });
  });
}
