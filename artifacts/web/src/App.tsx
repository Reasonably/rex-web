import { BrowserRouter, Route, Routes, useParams } from 'react-router-dom';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { LinkProvider } from '@astryxdesign/core/Link';
import koKR from '@astryxdesign/core/locales/ko-KR.generated.js';
import { AppLink } from './components/AppLink.tsx';
import ArtifactPage from './pages/ArtifactPage.tsx';
import EmbedCommentsPage from './pages/EmbedCommentsPage.tsx';
import FeedPage from './pages/FeedPage.tsx';
import NotFoundPage from './pages/NotFoundPage.tsx';

const MESSAGES = { 'ko-KR': koKR };

// A new id gets a fresh page, so no state of the previous artifact stays on screen.
function ArtifactRoute() {
  const { id = '' } = useParams();
  return <ArtifactPage key={id} />;
}

// A published page can hold this app in a frame. There the app shows the comment panel and nothing else,
// so no link inside the frame leads to the feed or to another artifact.
const IS_FRAMED = window.parent !== window;

export default function App() {
  return (
    <InternationalizationProvider locale="ko-KR" messages={MESSAGES}>
      <LayerProvider>
        <BrowserRouter>
          <LinkProvider component={AppLink}>
            {IS_FRAMED ? (
              <Routes>
                <Route path="/embed/comments" element={<EmbedCommentsPage />} />
                <Route path="*" element={null} />
              </Routes>
            ) : (
              <Routes>
                <Route path="/" element={<FeedPage />} />
                <Route path="/a/:id" element={<ArtifactRoute />} />
                <Route path="/a/:id/v/:n" element={<ArtifactRoute />} />
                <Route path="/embed/comments" element={<EmbedCommentsPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            )}
          </LinkProvider>
        </BrowserRouter>
      </LayerProvider>
    </InternationalizationProvider>
  );
}
