// The Wi-Fi link of one interface (net_route.rs `link_of`): its rate and its signal. Neither needs the
// location permission, which the network's name does.
#import <CoreWLAN/CoreWLAN.h>

// False when `name` is not a Wi-Fi interface.
bool fp_wifi_link(const char *name, double *mbps, long *rssi) {
    @autoreleasepool {
        NSString *wanted = [NSString stringWithUTF8String:name];
        for (CWInterface *i in [CWWiFiClient sharedWiFiClient].interfaces) {
            if (![i.interfaceName isEqualToString:wanted]) continue;
            *mbps = i.transmitRate;
            *rssi = i.rssiValue;
            return true;
        }
        return false;
    }
}
