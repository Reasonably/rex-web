import hljs from 'highlight.js/lib/common';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import groovy from 'highlight.js/lib/languages/groovy';

hljs.registerLanguage('dart', dart);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('groovy', groovy);
hljs.registerAliases(['gradle'], { languageName: 'groovy' });

/**
 * Highlighted HTML of a code block, or null when the language is unknown.
 * It never guesses the language: a wrong guess colors plain text at random.
 */
export function highlightCode(code: string, language: string): string | null {
  const name = language.toLowerCase();
  if (name === '' || !hljs.getLanguage(name)) return null;
  try {
    return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}
