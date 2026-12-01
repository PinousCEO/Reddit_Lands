import { GAME_CONFIG } from '../../shared/config/gameConfig';
import sunriseLogo from '../art/lands-sunrise.webp';
import './logo.css';

export const Logo = ({ onLoad }: { onLoad?: () => void }) => (
  <img
    className="lands-logo"
    src={sunriseLogo}
    width={1200}
    height={651}
    alt={GAME_CONFIG.displayName}
    data-testid="logo"
    fetchPriority="high"
    onLoad={onLoad}
    draggable={false}
  />
);
