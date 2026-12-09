// The texts are bundled with the component instead of being loaded from admin/custom/i18n (jsonConfig
// `"i18n": true`): browsers kept the old files of a previous version in their cache.
import { I18n } from '@iobroker/gui-components';

import de from './i18n/de.json';
import en from './i18n/en.json';
import es from './i18n/es.json';
import fr from './i18n/fr.json';
import it from './i18n/it.json';
import nl from './i18n/nl.json';
import pl from './i18n/pl.json';
import pt from './i18n/pt.json';
import ru from './i18n/ru.json';
import uk from './i18n/uk.json';
import zhCn from './i18n/zh-cn.json';

let registered = false;

/** adds the texts of the components to the translations of the admin, once */
export function registerTranslations(): void {
    if (!registered) {
        registered = true;
        I18n.extendTranslations({ en, de, es, fr, it, nl, pl, pt, ru, uk, 'zh-cn': zhCn });
    }
}
